"""Add an existing conversation to a group without starting a new task."""
import os
from playwright.sync_api import expect, sync_playwright
from workbench_latest_anchor import enter

FIXTURE = """
group.mode='teamwork';
const engines=['codex','claude','antigravity','hermes'];
for(let i=0;i<100;i++){
  const id='old'+i;
  threads.push({id,backend:engines[i%4],title:i===86?'复核 HTML 截图':'项目会话 '+i,updatedAt:Date.now()-i,cwd:'I:/work/project'});
  items[id]=[];
}
window.calls=[];
const originalRequest=testRequest;
window.testRequest=async(method,route,body)=>{
  if(method==='POST' && route==='/workbench/groups/journal/members/new'){
    window.createCall=structuredClone(body);
    const id='created';
    threads.push({id,backend:body.backend,title:body.text,status:'idle'});
    items[id]=[];
    members.push({...body,threadId:id});
    return structuredClone({group,threadId:id});
  }
  if(method==='POST' && route==='/workbench/groups/journal/members'){
    window.calls.push(structuredClone(body));
    if(window.calls.length===1)throw Error('此操作仅支持在桌面端完成');
    await new Promise(r=>window.acceptJoin=r);
    const t=threads.find(x=>x.id===body.threadId);
    members.push({...body,backend:t.backend,title:t.title});
    return structuredClone({group,threadId:t.id});
  }
  return originalRequest(method,route,body);
};
"""

def verify(page, skin):
    enter(page,skin,FIXTURE)
    page.locator('.wb-rail [data-action=select-group][data-id=journal]').first.click()
    page.locator('.wb-team-switch').click()
    open_button = page.locator('[data-action=open-new-member]')
    open_button.click()
    form=page.locator('#wb-form-new-member')
    search=form.locator('#wb-nm-search')
    results=form.locator('.wb-nm-row')
    submit=form.locator('[type=submit]')
    expect(submit).to_be_disabled()
    expect(results).to_have_count(30)
    assert len({results.nth(i).locator('.wb-ge-meta').inner_text().split(' · ')[0] for i in range(4)}) == 4
    expect(results.filter(has_text='编辑文案')).to_have_count(0)
    form.get_by_role('button',name='显示更多',exact=False).click()
    expect(results).to_have_count(60)
    search.fill('没有这样的会话')
    search.press('Enter')
    expect(form.get_by_text('没有匹配的对话')).to_be_visible()
    search.fill('ＨＴＭＬ 复核')
    expect(results).to_have_count(1)
    results.first.click()
    expect(form.locator('.wb-nm-selection')).to_contain_text('复核 HTML 截图')
    form.get_by_role('button',name='更换').click()
    expect(search).to_have_value('ＨＴＭＬ 复核')
    results.first.click()
    name=form.locator('#wb-nm-name')
    role=form.locator('#wb-nm-role')
    name.fill('编辑')
    submit.click()
    assert name.evaluate('e=>!e.validity.valid')
    name.fill('小白')
    role.fill('实现工程师')
    form.get_by_role('button',name='新开对话').click()
    expect(form.locator('#wb-nm-backend')).to_be_visible()
    form.locator('summary').filter(has_text='模型与会话设置').click()
    expect(form.locator('#wb-nm-model')).to_be_visible()
    form.get_by_role('button',name='已有对话').click()
    expect(name).to_have_value('小白')
    expect(role).to_have_value('实现工程师')
    form.locator('summary').filter(has_text='职责与分工').click()
    form.locator('#wb-nm-note').fill('核对界面')
    form.locator('#wb-nm-scope').fill('src/ui')
    if skin!='desktop':
        page.set_viewport_size({'width':320,'height':360})
        role.focus()
        expect(submit).to_be_in_viewport()
        assert form.evaluate("e=>e.offsetWidth<=innerWidth && e.scrollWidth<=e.clientWidth+1")
        page.set_viewport_size({'width':360,'height':780})
    submit.click()
    expect(form.get_by_role('alert')).to_contain_text('请更新电脑连接器')
    expect(name).to_have_value('小白')
    expect(form.locator('.wb-nm-selection')).to_contain_text('复核 HTML 截图')
    submit.click()
    expect(submit).to_be_disabled()
    submit.dispatch_event('click')
    assert len(page.evaluate('calls'))==2
    page.evaluate('acceptJoin()')
    expect(form).to_have_count(0)
    expect(page.locator('.wb-topo [data-id="old86"]')).to_be_attached()
    assert page.evaluate('calls')==[{'threadId':'old86','name':'小白','role':'实现工程师','roleNote':'核对界面','scope':'src/ui'}]*2
    open_button.click()
    search.fill('复核')
    expect(form.get_by_text('没有匹配的对话')).to_be_visible()
    form.get_by_role('button',name='新开对话').click()
    form.locator('summary').filter(has_text='模型与会话设置').click()
    form.locator('#wb-nm-backend').select_option('claude')
    form.locator('#wb-nm-text').fill('校验新开会话')
    submit.click()
    expect(form).to_have_count(0)
    assert page.evaluate("createCall.backend==='claude' && createCall.text==='校验新开会话' && !('threadId' in createCall)")
    print('PASS',skin,'search all conversations, identity, source switch, keyboard height, failed delivery, retry and topology',flush=True)

if __name__=='__main__':
    with sync_playwright() as p:
        executable = os.environ.get('KH_TEST_CHROMIUM')
        browser = p.chromium.launch(executable_path=executable, channel=None if executable else 'msedge')
        for skin in ('minimal','codex','wechat','desktop'):
            mobile=skin!='desktop'
            page=browser.new_page(viewport={'width':360 if mobile else 1220,'height':780},has_touch=mobile,is_mobile=mobile)
            verify(page,skin)
            page.close()
        browser.close()
