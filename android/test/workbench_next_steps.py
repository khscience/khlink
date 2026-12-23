"""Claude next-step cards in single, merged and split workbench views."""
from playwright.sync_api import expect, sync_playwright
from workbench_latest_anchor import enter, split_view, wait_until

FIXTURE = r"""
threads[0].status='idle'; threads[1].status='completed';
items.editor=[]; items.reviewer=[];
const makeCard=(id,ask)=>({id,type:'claudeWrapUp',status:'completed',order:2,createdAt:Date.now(),
  nextStep:{recap:'已完成核对。',ask,blocked:true,actions:[
    {label:'稍后再说',message:'先等等。'}, {label:'继续',message:'继续检查。'}]}});
const oldCard=makeCard('old-box','旧问题');
const activeCard=makeCard('new-box','接下来怎么安排？');
items.reviewer.push({id:'old-user',type:'userMessage',text:'旧任务',order:1},oldCard,
  {id:'new-user',type:'userMessage',text:'新任务',order:3},
  {id:'cmd',type:'commandExecution',text:'查看文件',order:4},activeCard,
  {id:'closing',type:'agentMessage',text:'核对完成。',order:6});
let isActive=true, answerResolve;
window.answerPackets=[];
const ordinaryNext=window.testRequest;
window.testRequest=async(method,path,body)=>{
  if(path==='/workbench/command' && body.action==='workbench.claude.nextStep') {
    answerPackets.push(body);
    return new Promise(resolve=>{ answerResolve=resolve; });
  }
  const result=await ordinaryNext(method,path,body);
  if(path.includes('/threads/reviewer/items?')) result.nextSteps=isActive?[activeCard]:[];
  if(path.includes('/timeline?')) {
    const m=result.members.find(m=>m.threadId==='reviewer');
    m.nextSteps=isActive?[activeCard]:[];
    for(const c of [oldCard,activeCard]) result.entries.push({id:'reviewer:'+c.id,kind:'nextStep',item:c,
      threadId:'reviewer',backend:'claude',role:'配图',at:c.createdAt,order:c.order});
    result.entries.sort((a,b)=>(a.at-b.at)||(a.order-b.order));
  }
  return result;
};
window.finishNext=()=>{
  isActive=false;
  const call=answerPackets.at(-1);
  items.reviewer.push({id:'answered',type:'userMessage',text:'先等等。',requestId:call.args.requestId,order:20,createdAt:Date.now()});
  answerResolve({result:{accepted:true}});
};
"""


def verify(page, skin):
    enter(page,skin,FIXTURE)
    page.locator('.wb-rail [data-action=select-thread][data-id=reviewer]').first.click()
    cards=page.locator('#wb-stream .wb-next-step')
    expect(cards).to_have_count(2)
    old=cards.filter(has_text='旧问题')
    current=cards.filter(has_text='接下来怎么安排？')
    expect(old.get_by_role('button',name='稍后再说')).to_be_disabled()
    expect(current.get_by_role('button',name='稍后再说')).to_be_enabled()
    for process in page.locator('.wb-steps').all():
        expect(process).not_to_contain_text('接下来怎么安排')
    assert current.locator('xpath=preceding-sibling::*[1]').inner_text().find('核对完成')>=0
    composer=page.locator('#wb-composer-input')
    composer.fill('未完成的草稿')
    expect(current.get_by_role('button',name='稍后再说')).to_be_disabled()
    expect(current.locator('.wb-next-hint')).to_contain_text('草稿')
    composer.fill('')
    expect(current.get_by_role('button',name='稍后再说')).to_be_enabled()
    if skin!='desktop': page.evaluate('mobileBack()')
    page.locator('.wb-rail [data-action=select-group][data-id=journal]').first.click()
    current=page.locator('#wb-stream .wb-next-step').filter(has_text='接下来怎么安排？')
    expect(current).to_be_visible()
    expect(current).to_contain_text('配图')
    split_view(page,skin)
    if skin!='desktop': page.evaluate("KhMobileWorkbench.goToMember('reviewer')")
    current=page.locator('[data-reader=reviewer] .wb-next-step').filter(has_text='接下来怎么安排？')
    expect(current).to_be_visible()
    current.get_by_role('button',name='稍后再说').click()
    wait_until(page,'()=>answerPackets.length===1')
    packet=page.evaluate('answerPackets[0]')
    assert packet['threadId']=='reviewer' and packet['action']=='workbench.claude.nextStep'
    assert packet['args']['itemId']=='new-box' and packet['args']['choice']=='稍后再说'
    assert packet['args']['feedback']=='先等等。'
    outbox = page.locator('[data-reader=reviewer] .wb-outgoing')
    expect(outbox).to_contain_text('先等等。')
    expect(current.get_by_role('button',name='稍后再说')).to_be_disabled()
    page.evaluate('finishNext()')
    expect(outbox).to_have_count(0)
    expect(page.locator('[data-reader=reviewer] .is-user').filter(has_text='先等等。')).to_have_count(1)
    expect(page.locator('[data-reader=reviewer] .wb-next-step').filter(has_text='接下来怎么安排？').get_by_role('button',name='稍后再说')).to_be_disabled()
    print('PASS',skin,'Claude card display, draft, correct member, optimistic reply and history',flush=True)


if __name__=='__main__':
    with sync_playwright() as manager:
        browser=manager.chromium.launch(channel='msedge',args=['--disable-gpu'])
        for skin in ('minimal','codex','wechat','desktop'):
            page=browser.new_page(viewport={'width':1080 if skin=='desktop' else 370,'height':800},reduced_motion='reduce')
            page.set_default_timeout(12000)
            verify(page,skin)
            page.close()
        browser.close()
