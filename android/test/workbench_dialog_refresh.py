"""Verify modal boundaries and manual refresh across the Android/WebView bridge."""
from playwright.sync_api import expect, sync_playwright
from workbench_list_search import BRIDGE, ORIGIN, serve

CONTROLS = """
window.refreshEvents=[];
window.overlayEvents=[];
window.reads=[];
window.groupWrites=[];
let pendingGroupSave;
window.completeGroupSave = ok => {
  const {id, data}=pendingGroupSave;
  pendingGroupSave=null;
  if (!ok) { acceptWorkbench(id,false,'测试连接暂时中断'); return; }
  const saved = {id:'new-review-group',...data};
  groups.push(saved);
  acceptWorkbench(id,true,JSON.stringify({value:saved}));
};
window.KhAndroid.setListRefreshing = busy=>refreshEvents.push(busy);
window.KhAndroid.setWorkbenchOverlay = kind=>overlayEvents.push(kind);
const initialSend=KhAndroid.send.bind(KhAndroid);
KhAndroid.send=(id,method,route,raw)=>{
  reads.push(route);
  if (method==='POST' && route==='/workbench/groups') {
    const data=JSON.parse(raw);
    groupWrites.push(data);
    pendingGroupSave={id,data};
    return;
  }
  if (route.startsWith('/workbench/groups/new-review-group/timeline?')) {
    const group=groups.find(g=>g.id==='new-review-group');
    queueMicrotask(()=>acceptWorkbench(id,true,JSON.stringify({value:{group,members:group.members,entries:[]}})));
    return;
  }
  if (route==='/workbench/bootstrap' && window.rejectRead) {
    queueMicrotask(()=>acceptWorkbench(id,false,'测试电脑暂时离线'));
    return;
  }
  initialSend(id,method,route,raw);
};
"""

def verify(page,skin):
    page.goto(ORIGIN+'mobile.html')
    page.evaluate('id=>applyWorkbenchTheme({id,tokens:{}})',skin)
    row=page.locator('[data-action=select-thread][data-id=case-5]')
    row.click()
    expect(page.locator('#wb-composer-input')).to_be_visible()
    if skin == 'codex':
        page.locator('#wb-composer-bar [data-pop=model]').click()
        page.wait_for_function("overlayEvents.at(-1)==='menu'")
        assert not page.locator('#wb-stage').evaluate('e=>e.inert')
        page.evaluate('KhMobileWorkbench.dismissMenu()')
        expect(page.locator('#wb-composer-bar .wb-cpop')).to_have_count(0)
        page.wait_for_function("overlayEvents.at(-1)==='none'")
        expect(page.locator('#wb-composer-input')).to_be_visible()
    page.evaluate('mobileBack()')
    expect(row).to_be_visible()

    page.evaluate("""()=>{
      reads.length=0;window.holdReads=true;
      KhMobileWorkbench.openListAction('refresh');
      KhMobileWorkbench.openListAction('refresh');
    }""")
    assert page.evaluate("refreshEvents")==[True]
    assert page.evaluate("reads")==['/workbench/bootstrap']
    page.evaluate("window.holdReads=false;releaseRead.splice(0).forEach(send=>send())")
    page.wait_for_function("refreshEvents.at(-1)===false")
    assert page.evaluate("!reads.some(p=>p.includes('/items?'))")
    page.evaluate("window.rejectRead=true;KhMobileWorkbench.openListAction('refresh')")
    status=page.locator('#mobile-status')
    expect(status).to_contain_text('工作台连接中断')
    expect(status).to_be_visible()
    # Keep the simulated computer offline until the user retries. A single
    # failed read may recover during the automatic retry on a busy test host.
    page.evaluate('window.rejectRead=false')
    status.get_by_role('button',name='重试').click()
    expect(status).to_be_hidden()
    assert page.evaluate("!document.querySelector('#mobile-status').classList.contains('is-offline')")

    # The chooser lives in the native window. Each selection must open exactly one
    # WebView form and leave back navigation to dismiss that form in one press.
    for action, form in [('open-new-task','new-task'), ('open-new-group','group'),
                         ('open-group-plan','group-plan'), ('open-compare','compare')]:
        assert page.evaluate("action => KhMobileWorkbench.openListAction(action)", action)
        expect(page.locator(f'#wb-form-{form}')).to_be_visible()
        expect(page.locator('#mobile-sheet-root')).to_be_hidden()
        assert not page.evaluate("KhMobileWorkbench.openListAction('open-new-task')")
        page.wait_for_function("overlayEvents.at(-1)==='page'")
        assert page.evaluate("document.querySelector('.wb-rail').inert && !document.getElementById('workbench-view').inert")
        page.evaluate("mobileBack()")
        page.wait_for_function("!document.querySelector('.wb-rail').inert && overlayEvents.at(-1)==='none'")
        expect(row).to_be_visible()

def verify_group_editor(page):
    assert page.evaluate("KhMobileWorkbench.openListAction('open-new-group')")
    form = page.locator('#wb-form-group')
    name = form.locator('#wb-ge-name')
    expect(form).to_be_visible()
    expect(name).not_to_be_focused()
    name.fill('页面外观复核')
    form.locator('#wb-ge-goal').fill('核对三个手机主题')
    member = form.locator('.wb-ge-chk[value="case-5"]')
    member.check()
    role = form.locator('.wb-ge-role[data-tid="case-5"]')
    role.fill('界面审阅')
    form.locator('.wb-ge-note[data-tid="case-5"]').fill('核对手机列表')
    form.locator('.wb-ge-chk[value="case-8"]').check()
    page.evaluate('KhWorkbench.reload()')

    def verify_draft():
        expect(name).to_have_value('页面外观复核')
        expect(form.locator('#wb-ge-goal')).to_have_value('核对三个手机主题')
        expect(member).to_be_checked()
        expect(form.locator('.wb-ge-chk[value="case-8"]')).to_be_checked()
        expect(role).to_have_value('界面审阅')
        expect(form.locator('.wb-ge-note[data-tid="case-5"]')).to_have_value('核对手机列表')

    verify_draft()
    save = form.locator('[type=submit]')
    save.click()
    page.wait_for_function('groupWrites.length===1')
    page.evaluate('completeGroupSave(false)')
    expect(save).to_be_enabled()
    verify_draft()

    save.click()
    page.wait_for_function('groupWrites.length===2')
    form.evaluate('el=>el.requestSubmit()')
    assert page.evaluate('groupWrites.length')==2
    request = page.evaluate('groupWrites[1]')
    assert request['name']=='页面外观复核' and request['goal']=='核对三个手机主题'
    assert [m['threadId'] for m in request['members']]==['case-5','case-8']
    assert request['members'][0]['role']=='界面审阅' and request['members'][0]['roleNote']=='核对手机列表'
    page.evaluate('completeGroupSave(true)')
    expect(form).to_have_count(0)
    page.wait_for_function("document.body.dataset.detailKind==='group' && KhWorkbench.getContext().group?.id==='new-review-group'")
    expect(page.locator('#mobile-head-title')).to_contain_text('页面外观复核')
    assert page.evaluate('groupWrites.length')==2

if __name__=='__main__':
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch(channel='msedge')
        for skin in ['codex','minimal','wechat']:
            page = browser.new_page(viewport={'width':305,'height':650},is_mobile=True,has_touch=True)
            page.route(ORIGIN+'**',serve)
            page.add_init_script(BRIDGE+CONTROLS)
            verify(page,skin)
            verify_group_editor(page)
            print(skin,'refresh, modal focus, group draft, save retry and duplicate prevention PASS',flush=True)
            page.close()
        browser.close()
