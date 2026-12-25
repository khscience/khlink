"""Claude SDK and Codex questions remain answerable in the shared workbench."""
from playwright.sync_api import expect, sync_playwright
from workbench_latest_anchor import enter, wait_until
import json

FIXTURE = r"""
const claudeApproval={requestId:'cc-question',backend:'claude',request:{type:'question',questions:[
  {question:'茶还是水？',options:[{label:'茶'},{label:'水'}]}]}};
const codexQuestion={kind:'question',async:true,canSkip:true,questions:[
  {id:JSON.stringify(['request_user_input_async','codex-question',0]),question:'选哪个？',options:['甲','乙']}]};
const codexApproval={rpcId:'42',backend:'codex',request:{kind:'user_input',questions:[
  {id:'places',title:'去哪里？',multiple:true,allowCustomInput:true,options:[
    {label:'公园',value:'park'},{label:'博物馆',value:'museum'},{label:'其他',value:'__custom__',custom:true}]}]}};
window.questionPackets=[];
const previousQuestionRequest=window.testRequest;
window.testRequest=async(method,path,body)=>{
  if(path==='/workbench/command' && ['approval.resolve','turn.steer'].includes(body.action)) {
    questionPackets.push(body); return {result:{accepted:true}};
  }
  const data=await previousQuestionRequest(method,path,body);
  if(path.includes('/timeline?')) {
    data.members.find(m=>m.threadId==='reviewer').approvals=[claudeApproval];
    data.members.find(m=>m.threadId==='editor').question=codexQuestion;
    data.members.find(m=>m.threadId==='editor').approvals=[codexApproval];
  }
  return data;
};
"""


def verify(page, skin):
    enter(page,skin,FIXTURE)
    page.locator('.wb-rail [data-action=select-group][data-id=journal]').first.click()
    claude=page.locator('#wb-g-tray [data-q-card][data-thread-id=reviewer]')
    codex=page.locator('#wb-g-tray [data-q-card][data-thread-id=editor][data-request-id=codex-question]')
    rpc=page.locator('#wb-g-tray [data-q-card][data-thread-id=editor][data-request-id="42"]')
    expect(claude).to_contain_text('茶还是水？')
    expect(codex).to_contain_text('选哪个？')
    claude.get_by_role('button',name='水',exact=True).click()
    wait_until(page,'()=>questionPackets.length===1')
    cc=page.evaluate('questionPackets[0]')
    assert cc['threadId']=='reviewer' and cc['args']['requestId']=='cc-question'
    assert cc['action']=='approval.resolve' and cc['args']['answers']=={'茶还是水？':'水'}
    codex.get_by_role('button',name='甲',exact=True).click()
    wait_until(page,'()=>questionPackets.length===2')
    cx=page.evaluate('questionPackets[1]')
    assert cx['threadId']=='editor' and cx['action']=='turn.steer'
    assert json.loads(cx['args']['text'].splitlines()[1])[0]['answer']=='甲'
    expect(rpc).to_contain_text('多选')
    expect(rpc.get_by_role('button',name='其他',exact=True)).to_have_count(0)
    rpc.get_by_role('button',name='公园',exact=True).click()
    rpc.get_by_role('button',name='博物馆',exact=True).click()
    if skin!='desktop':
        expect(rpc.locator('.wb-question-custom')).to_be_hidden()
        rpc.get_by_role('button',name='其他回答…').click()
    rpc.locator('.wb-question-custom').fill('书店')
    rpc.get_by_role('button',name='提交选择').click()
    wait_until(page,'()=>questionPackets.length===3')
    rpc_packet=page.evaluate('questionPackets[2]')
    assert rpc_packet['threadId']=='editor' and rpc_packet['action']=='approval.resolve'
    assert rpc_packet['args']['answers']=={'places':{'answers':['park','museum','书店']}}
    print('PASS',skin,'Claude background and Codex async questions target their own member',flush=True)


if __name__=='__main__':
    with sync_playwright() as manager:
        browser=manager.chromium.launch(channel='msedge',args=['--disable-gpu'])
        for skin in ('minimal','codex','wechat','desktop'):
            page=browser.new_page(viewport={'width':1080 if skin=='desktop' else 370,'height':800})
            page.set_default_timeout(12000)
            verify(page,skin)
            page.close()
        browser.close()
