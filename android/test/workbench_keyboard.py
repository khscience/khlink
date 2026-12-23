"""Exercise the mobile group composer at Android keyboard heights in all three skins."""
from playwright.sync_api import expect, sync_playwright
from workbench_list_search import ORIGIN, serve

FIXTURE = """
const members = ['codex', 'claude'].map(backend => ({
    threadId: backend, backend, role: backend, title: backend, status: 'idle'
}));
const group = {id:'test-group', name:'双人群', mode:'free', members};
window.KhAndroid = {send(id, method, route) {
    if (route.includes('/events?')) return;
    let value = {};
    if (route === '/workbench/groups') value = {groups:[group]};
    if (route === '/workbench/bootstrap') value = {threads:members.map(m=>({...m,id:m.threadId})),groups:[group],prefs:{},seq:1};
    if (route.includes('/timeline?')) value = {group,members,entries:[]};
    queueMicrotask(()=>acceptWorkbench(id,true,JSON.stringify({value})));
}};
"""

def verify(page, skin):
    page.route(ORIGIN+'**', serve)
    page.add_init_script(FIXTURE)
    page.goto(ORIGIN+'mobile.html')
    page.evaluate('id=>applyWorkbenchTheme({id,tokens:{}})', skin)
    group = page.locator('#wb-rail-scroll [data-action=select-group][data-id=test-group]')
    expect(group).to_be_visible()
    group.click()
    page.wait_for_function("document.body.dataset.detailKind==='group' && KhWorkbench.getContext().group?.id==='test-group'")
    composer = page.locator('#wb-composer-input')
    send = page.locator('#wb-composer-btns [data-action=send-group]')
    # WeChat reveals its send button only after typing.
    composer.fill('请核对这项修改。')
    expect(composer).to_be_focused()
    expect(send).to_be_visible()
    for height in (310,350,430,520,770):
        page.set_viewport_size({'width':375,'height':height})
        # Match the CSS height set by AndroidView after the IME changes its bounds.
        page.evaluate("h=>document.documentElement.style.height=h+'px'",height)
        assert page.locator('.m-group-bar').is_visible()==(skin!='wechat' and height==770)
        expect(page.locator('#wb-g-collab')).to_be_hidden()
        for control in (composer,send):
            expect(control).to_be_visible()
            bounds = control.bounding_box()
            assert bounds and 0<=bounds['y']<=height-bounds['height']+1, (skin,height,bounds)
    print(skin,'PASS group list to composer, keyboard heights 310/350/430/520/770',flush=True)

if __name__=='__main__':
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch(channel='msedge')
        for skin in ('codex','minimal','wechat'):
            page = browser.new_page(viewport={'width':375,'height':770},is_mobile=True,has_touch=True)
            verify(page,skin)
            page.close()
        browser.close()
