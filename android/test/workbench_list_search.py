"""Search the mobile aggregate list through the same commands as the native toolbar."""
import os
from pathlib import Path
from zipfile import ZipFile
from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[2]
ORIGIN = "https://workbench.khlink.invalid/"

BRIDGE = """
const groups = [{id:'match-group', name:'封面评审组', mode:'parallel',
  members:[{threadId:'case-5',role:'设计',title:'新封面'}]}];
const threads = Array.from({length:90},(_,i)=>({id:'case-'+i,backend:'codex',status:'idle',
  title:i===5?'封面色彩讨论':'编辑记录 '+i, updatedAt:1700000000000-i*1000}));
window.seedActivity = () => {
  // A group with several pending relays is still one result, and all recently finished rows are actionable.
  groups.push({id:'relay',name:'只匹配这一组',members:[],pendingRelays:[{},{}]});
  const now = Date.now();
  for (let i=0;i<7;i++) {
    Object.assign(threads[i],{updatedAt:now-i,status:i===5?'waiting_for_input':'completed'});
  }
  threads[0].title = '';
};
window.bridgeEvents = [];
window.releaseRead = [];
window.KhAndroid={
  setListSearchActive:active=>bridgeEvents.push(['search',active]),
  showListSearchKeyboard:()=>bridgeEvents.push(['keyboard']),
  close:()=>bridgeEvents.push(['exit']),
  send(id,method,path) {
    if(path.includes('/events?')) return;
    const value=path.endsWith('/bootstrap')?{threads,groups,seq:1}:path.endsWith('/groups')?{groups}:
      path.includes('/timeline?')?{group:groups[0],members:groups[0].members,entries:[]}:{items:[]};
    const send=()=>acceptWorkbench(id,true,JSON.stringify({value}));
    if (window.holdReads) releaseRead.push(send); else queueMicrotask(send);
  }
};
"""

# When testing an installed build, never fill gaps from either source tree.
def apk_assets(path):
    prefix = 'assets/workbench/'
    with ZipFile(path) as apk:
        return {name[len(prefix):]: apk.read(name) for name in apk.namelist() if name.startswith(prefix)}


APK = os.environ.get('KHLINK_WORKBENCH_APK')
PACKAGED = apk_assets(APK) if APK else None
CONTENT_TYPES = {'.js': 'text/javascript', '.html': 'text/html', '.css': 'text/css', '.png': 'image/png'}


def serve(route):
    name = route.request.url.removeprefix(ORIGIN)
    if PACKAGED is not None:
        if name in PACKAGED:
            route.fulfill(body=PACKAGED[name], content_type=CONTENT_TYPES.get(Path(name).suffix, 'application/octet-stream'))
        else:
            route.abort()
        return
    for directory in [ROOT/"android/app/src/main/assets/workbench", ROOT/"kh-link-desktop/src"]:
        path = directory/name
        if path.is_file():
            route.fulfill(path=path)
            return
    route.abort()

def verify(page, skin):
    search = page.locator('#wb-search')
    scroll = page.locator('#wb-rail-scroll')
    row = page.locator('[data-action=select-thread][data-id=case-5]')
    group = page.locator('[data-action=select-group][data-id=match-group]')
    page.goto(ORIGIN+'mobile.html')
    page.evaluate('id=>applyWorkbenchTheme({id,tokens:{}})',skin)
    expect(search).to_be_hidden()
    # Searching works from the first tap, even before the computer returns the list.
    assert page.evaluate("KhMobileWorkbench.openListAction('search')")
    expect(search).to_be_focused()
    search.fill('封面')
    page.evaluate("window.holdReads=false;releaseRead.splice(0).forEach(reply=>reply())")
    expect(row).to_be_visible()
    expect(group).to_be_visible()
    expect(page.locator('#wb-rail-scroll [data-action=select-thread]')).to_have_count(1)
    page.locator('#mobile-search-done').click()
    expect(search).to_be_hidden()
    offset = scroll.evaluate('el=>el.scrollTop=435')
    assert scroll.evaluate('el=>el.scrollTop') == offset
    page.evaluate("KhMobileWorkbench.openListAction('search')")
    expect(search).to_be_focused()
    search.fill("封面")
    row.click()
    expect(page.locator('#wb-composer-input')).to_be_visible()
    expect(search).to_be_hidden()
    assert page.evaluate("bridgeEvents.filter(e=>e[0]==='search').at(-1)[1]") is False
    # A single edge swipe can deliver two back events. The second must
    # leave the list and the original search query intact.
    page.evaluate("() => { mobileBack(); mobileBack() }")
    expect(search).to_have_value("封面")
    expect(search).not_to_be_focused()
    expect(group).to_be_visible()
    assert page.evaluate("bridgeEvents.filter(e=>e[0]==='keyboard').length")==2
    group.click()
    expect(search).to_be_hidden()
    page.evaluate("() => { mobileBack(); mobileBack() }")
    expect(search).to_have_value("封面")
    expect(search).to_be_visible()
    search.fill("无匹配的关键词")
    expect(scroll).to_contain_text("没有匹配")
    search.press('Escape')
    expect(search).to_be_hidden()
    assert scroll.evaluate('el=>el.scrollTop')==offset
    assert page.evaluate("!bridgeEvents.some(e=>e[0]==='exit')")
    page.evaluate('async()=>{seedActivity();await KhWorkbench.reload()}')
    attention = page.locator('[data-filter=attention]')
    expect(page.locator('[data-filter=all] .wb-tab-count')).to_have_text('92')
    expect(attention.locator('.wb-tab-count')).to_have_text('9')
    attention.click()
    expect(attention).to_have_attribute('aria-pressed', 'true')
    expect(scroll.locator('[data-action=select-group], [data-action=select-thread]')).to_have_count(9)
    expect(scroll.locator('[data-id=case-0] .wb-row-title')).to_have_text('未命名任务')
    expect(row.get_by_role('img', name='等待处理')).to_have_count(1)
    expect(scroll.locator('.wb-row-more-btn, [data-action=open-row-menu], [data-action=group-row-menu]')).to_have_count(0)
    for mode in ('project','agent'):
        page.select_option('#wb-groupby',value=mode)
        page.evaluate("KhMobileWorkbench.openListAction('search')")
        search.fill('只匹配这一组')
        expect(scroll.locator('[data-action=select-group]')).to_have_count(1)
        expect(scroll.locator('.wb-status-note')).to_have_count(0)
        expect(attention.locator('.wb-tab-count')).to_have_text('1')
        page.locator('#mobile-search-done').click()
    assert page.evaluate("KhMobileWorkbench.openListAction('open-new-group')")
    expect(page.locator('#wb-modal-root')).to_contain_text('群')
    page.evaluate("mobileBack()")
    expect(page.locator('#mobile-search-done')).to_be_hidden()
    expect(page.locator('#wb-modal-root')).to_be_empty()
    assert page.evaluate("!bridgeEvents.some(e=>e[0]==='exit')")
    # Model a separate gesture after the detail-to-list guard has expired.
    remaining = page.evaluate("Math.max(0, Math.ceil(listBackGuardUntil - performance.now()))")
    assert remaining <= 650
    if remaining:
        page.wait_for_timeout(remaining + 16)
    page.evaluate("mobileBack()")
    assert page.evaluate("bridgeEvents.filter(e=>e[0]==='exit').length") == 1

if __name__=="__main__":
    with sync_playwright() as pw:
        browser = pw.chromium.launch(channel="msedge")
        for skin,width in [('codex',305),('minimal',360),('wechat',360)]:
            page = browser.new_page(viewport={'width':width,'height':710}, is_mobile=True, has_touch=True)
            page.route(ORIGIN+'**',serve)
            page.add_init_script("window.holdReads=true;"+BRIDGE)
            verify(page,skin)
            print('PASS',skin,'cold search, threads, groups, back, scroll, create')
            page.close()
        browser.close()
