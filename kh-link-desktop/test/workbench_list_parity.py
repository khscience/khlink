"""Desktop and Android must expose the same rows in the same order for each filter."""
from pathlib import Path
import sys

from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / 'android/test'))
from workbench_ai_group import DESKTOP, MOBILE
from workbench_list_search import ORIGIN, serve

FIXTURE = """
const threads = [
  {id:'recent',title:'光谱报告',backend:'codex',cwd:'C:/lab',updatedAt:4*60000},
  {id:'old',title:'早期笔记',backend:'hermes',cwd:'C:/archive',updatedAt:1*60000},
  {id:'pin',title:'参照样例',backend:'pi',cwd:'C:/reference',pinned:true,updatedAt:2*60000},
  {id:'live',title:'待审样本',backend:'claude',cwd:'C:/samples',status:'waiting_for_input',updatedAt:6*60000},
];
const groups = [
  {id:'quiet',name:'资料组',mode:'parallel',members:[{threadId:'recent',backend:'codex',role:'记录'}],updatedAt:3*60000},
  {id:'review',name:'校验组',mode:'teamwork',members:[],pendingRelays:[{},{}],updatedAt:5*60000},
];
window.testRequest=async(method,path)=>{
  if (path==='/workbench/bootstrap') return {storageScope:'pc',workspace:'C:/lab',threads,groups,seq:1};
  if (path==='/workbench/groups') return {storageScope:'pc',groups};
  if (path.startsWith('/workbench/events')) return new Promise(()=>{});
  return {items:[]};
};
"""


def verify(browser, skin):
    mobile = skin != 'desktop'
    page = browser.new_page(viewport={'width': 360 if mobile else 1240, 'height': 780}, is_mobile=mobile, has_touch=mobile)
    page.add_init_script(FIXTURE + (MOBILE if mobile else DESKTOP))
    if mobile:
        page.route(ORIGIN + '**', serve)
        page.goto(ORIGIN + 'mobile.html')
        page.evaluate('id=>applyWorkbenchTheme({id,tokens:{}})', skin)
    else:
        page.goto((ROOT / 'kh-link-desktop/src/index.html').as_uri())
        page.evaluate("KhProfiles.navigate('workbench')")
    page.evaluate("KhWorkbench.reloadIndex()")
    rail = page.locator('#wb-rail-scroll')
    rows = rail.locator('[data-action=select-thread],[data-action=select-group]')
    def ids(): return rows.evaluate_all("r=>r.map(v=>v.dataset.id)")
    expect(rows).to_have_count(6)
    assert ids() == ['live', 'review', 'pin', 'recent', 'quiet', 'old'], ids()
    for key, count in [('all',6),('attention',2),('groups',2)]:
        expect(page.locator(f'[data-filter={key}] .wb-tab-count')).to_have_text(str(count))
    page.locator('[data-filter=attention]').click()
    assert ids() == ['live','review']
    page.locator('[data-filter=groups]').click()
    assert ids() == ['review','quiet']
    page.locator('[data-filter=all]').click()
    if mobile:
        page.evaluate("KhMobileWorkbench.openListAction('search')")
    search = page.locator('#wb-search')
    search.fill('光谱报告')
    assert ids() == ['recent','quiet']
    expect(page.locator('[data-filter=all] .wb-tab-count')).to_have_text('2')
    expect(page.locator('[data-filter=groups] .wb-tab-count')).to_have_text('1')
    expect(rail.locator('.wb-row-more-btn')).to_have_count(0)
    if not mobile:
        row = rail.locator('.wb-thread-row[data-id=recent]')
        row.click(button='right')
        dialog = page.get_by_role('dialog',name='光谱报告')
        expect(dialog.get_by_role('button',name='置顶会话')).to_be_visible()
        page.keyboard.press('Escape')
        expect(page.locator('#wb-ctx-menu')).to_have_count(0)
        row.focus()
        assert row.evaluate("""r=>{const b=s=>r.querySelector(s).getBoundingClientRect();
          const title=b('.wb-row-title'), time=b('.wb-row-time'), sub=b('.wb-row-cwd');
          return title.right <= time.left+1 && title.bottom<=sub.top+1}""")
        page.keyboard.press('Control+k')
        expect(page.locator('#wb-palette-input')).to_be_visible()
    page.close()
    print(skin, 'mixed chronological rows, pending and pinned, group search, counts and actions PASS', flush=True)


def verify_desktop_stable_time_buckets(browser):
    """Desktop rows sharing the same displayed relative time bucket sort stably by title instead of swapping on millisecond updates."""
    fixture = """
const baseNow = Date.now();
const threads = [
  {id:'just-z',title:'12 khLink',backend:'antigravity',cwd:'C:/lab',status:'running',updatedAt:baseNow - 2_000},
  {id:'just-a',title:'02 总体调度',backend:'codex',cwd:'C:/lab',status:'running',updatedAt:baseNow - 40_000},
  {id:'just-m',title:'03 khQuant 主程序',backend:'claude',cwd:'C:/lab',status:'running',updatedAt:baseNow - 15_000},
  {id:'min1-b',title:'方案评审',backend:'codex',cwd:'C:/lab',status:'running',updatedAt:baseNow - 70_000},
  {id:'min1-a',title:'代码重构',backend:'codex',cwd:'C:/lab',status:'running',updatedAt:baseNow - 110_000},
  {id:'min2',title:'安全巡检',backend:'codex',cwd:'C:/lab',status:'running',updatedAt:baseNow - 150_000},
];
window.bumpThread = (id, deltaMs) => {
  const t = threads.find(x => x.id === id);
  if (t) t.updatedAt = Date.now() - deltaMs;
};
window.testRequest = async (method, path) => {
  if (path === '/workbench/bootstrap') return {storageScope:'pc',workspace:'C:/lab',threads,groups:[],seq:1};
  if (path === '/workbench/groups') return {storageScope:'pc',groups:[]};
  if (path.startsWith('/workbench/events')) return new Promise(() => {});
  return {items:[]};
};
"""
    page = browser.new_page(viewport={'width': 1240, 'height': 780})
    page.add_init_script(fixture + DESKTOP)
    page.goto((ROOT / 'kh-link-desktop/src/index.html').as_uri())
    page.evaluate("KhProfiles.navigate('workbench')")
    page.evaluate("KhWorkbench.reloadIndex()")
    rows = page.locator('#wb-rail-scroll [data-action=select-thread]')
    def ids(): return rows.evaluate_all("r=>r.map(v=>v.dataset.id)")
    expect(rows).to_have_count(6)
    expected = ['just-a', 'just-m', 'just-z', 'min1-a', 'min1-b', 'min2']
    assert ids() == expected, ids()
    # Millisecond updates within the same "刚刚" bucket must NOT reorder rows!
    page.evaluate("async () => { window.bumpThread('just-z', 500); window.bumpThread('just-m', 100); await KhWorkbench.reloadIndex(); }")
    assert ids() == expected, ids()
    # Moving a "1 分钟前" row into "刚刚" promotes it into the "刚刚" bucket at its alphabetical slot.
    page.evaluate("async () => { window.bumpThread('min1-a', 1000); await KhWorkbench.reloadIndex(); }")
    assert ids() == ['just-a', 'just-m', 'just-z', 'min1-a', 'min1-b', 'min2'], ids()
    page.close()
    print('desktop stable relative-time bucket + title tie-break sorting PASS', flush=True)


def verify_mobile_minute_order(browser):
    """On the phone, rows of one clock minute and running rows hold their title order."""
    fixture = """
const minute = Math.floor(Date.now() / 60000) * 60000 - 6 * 3600000;
const threads = [
  {id:'run-b',title:'方案评审',backend:'codex',cwd:'C:/lab',status:'running',updatedAt:minute + 61000},
  {id:'run-a',title:'安全巡检',backend:'claude',cwd:'C:/lab',status:'running',updatedAt:minute},
  {id:'same-10',title:'10 笔记',backend:'codex',cwd:'C:/lab',status:'idle',updatedAt:minute + 50000},
  {id:'same-2',title:'2 看板',backend:'pi',cwd:'C:/lab',status:'idle',updatedAt:minute + 1000},
  {id:'newer',title:'最后更新',backend:'codex',cwd:'C:/lab',status:'idle',updatedAt:minute + 60000},
];
window.bump = (id, at) => { threads.find(x => x.id === id).updatedAt = minute + at; };
window.testRequest = async (method, path) => {
  if (path === '/workbench/bootstrap') return {storageScope:'pc-minute',workspace:'C:/lab',threads,groups:[],seq:1};
  if (path === '/workbench/groups') return {storageScope:'pc-minute',groups:[]};
  if (path.startsWith('/workbench/events')) return new Promise(() => {});
  return {items:[]};
};
"""
    page = browser.new_page(viewport={'width': 360, 'height': 780}, is_mobile=True, has_touch=True)
    page.add_init_script(fixture + MOBILE)
    page.route(ORIGIN + '**', serve)
    page.goto(ORIGIN + 'mobile.html')
    page.evaluate("KhWorkbench.reloadIndex()")
    rows = page.locator('#wb-rail-scroll [data-action=select-thread]')
    def ids(): return rows.evaluate_all("r=>r.map(v=>v.dataset.id)")
    expect(rows).to_have_count(5)
    expected = ['run-a', 'run-b', 'newer', 'same-2', 'same-10']
    assert ids() == expected, ids()
    # Running rows report progress in turn, across minutes; nothing trades places.
    page.evaluate("async () => { bump('run-b', 180000); bump('same-10', 59000); await KhWorkbench.reloadIndex(); }")
    assert ids() == expected, ids()
    page.evaluate("async () => { bump('run-a', 240000); bump('same-2', 20000); await KhWorkbench.reloadIndex(); }")
    assert ids() == expected, ids()
    # A later minute still moves a finished row up.
    page.evaluate("async () => { bump('same-10', 120000); await KhWorkbench.reloadIndex(); }")
    assert ids() == ['run-a', 'run-b', 'same-10', 'newer', 'same-2'], ids()
    page.close()
    print('mobile same-minute and running title order PASS', flush=True)


def verify_hide_grouped_threads(browser):
    """Settings toggle hides conversations that belong to an active group from the standalone list."""
    fixture = """
const now = Date.now();
const threads = [
  {id:'g-run',title:'已入群运行中',backend:'codex',cwd:'C:/lab',status:'running',hasApproval:true,updatedAt:now - 5_000},
  {id:'g-idle',title:'已入群空闲中',backend:'claude',cwd:'C:/lab',status:'idle',updatedAt:now - 3600_000},
  {id:'solo',title:'独立普通对话',backend:'antigravity',cwd:'C:/lab',status:'idle',updatedAt:now - 7200_000},
];
const groups = [
  {id:'grp1',name:'核心协作群',mode:'teamwork',updatedAt:now - 3_000,members:[
    {threadId:'g-run',backend:'codex',name:'Codex',role:'实现工程师'},
    {threadId:'g-idle',backend:'claude',name:'Claude',role:'审稿人'},
  ]},
];
window.testRequest = async (method, path) => {
  if (path === '/workbench/bootstrap') return {storageScope:'pc-hide',workspace:'C:/lab',threads,groups,seq:1};
  if (path === '/workbench/groups') return {storageScope:'pc-hide',groups};
  if (path.startsWith('/workbench/events')) return new Promise(() => {});
  return {items:[]};
};
"""
    page = browser.new_page(viewport={'width': 1240, 'height': 780})
    page.add_init_script("if (!sessionStorage.getItem('initCleared')) { sessionStorage.setItem('initCleared', '1'); localStorage.removeItem('khlink.workbench.hideGroupedThreads'); }" + fixture + DESKTOP)
    page.goto((ROOT / 'kh-link-desktop/src/index.html').as_uri())
    page.evaluate("KhProfiles.navigate('workbench')")
    page.evaluate("KhWorkbench.reloadIndex()")

    thread_rows = page.locator('#wb-rail-scroll [data-action=select-thread]')
    group_rows = page.locator('#wb-rail-scroll [data-action=select-group]')
    expect(thread_rows).to_have_count(3)
    expect(group_rows).to_have_count(1)
    expect(page.locator('[data-filter=all] .wb-tab-count')).to_have_text('4')

    # Open Desktop Settings -> General and flip the new switch ON.
    page.locator('#nav-settings').click()
    expect(page.locator('#settings-view')).to_be_visible()
    toggle = page.locator('#sheet-hide-grouped-toggle')
    expect(toggle).to_be_attached()
    expect(toggle).not_to_be_checked()
    toggle.locator('..').click()
    expect(toggle).to_be_checked()

    shot_dir = ROOT / '.build' / 'member452'
    shot_dir.mkdir(parents=True, exist_ok=True)
    page.screenshot(path=str(shot_dir / 'desktop-settings-hide-grouped.png'))

    # Return to workbench and verify grouped threads are hidden from standalone rows.
    page.locator('#settings-back').click()
    expect(thread_rows).to_have_count(1)
    assert thread_rows.evaluate_all("r => r.map(v => v.dataset.id)") == ['solo']
    expect(group_rows).to_have_count(1)
    expect(page.locator('[data-filter=all] .wb-tab-count')).to_have_text('2')
    expect(page.locator('[data-filter=attention] .wb-tab-count.alert')).to_have_text('1')

    # Attention tab shows only the active group (no duplicate grouped thread).
    page.locator('[data-filter=attention]').click()
    expect(thread_rows).to_have_count(0)
    expect(group_rows).to_have_count(1)
    page.locator('[data-filter=all]').click()

    # Grouping by agent still hides grouped threads.
    page.locator('#wb-groupby').select_option('agent')
    expect(thread_rows).to_have_count(1)
    expect(group_rows).to_have_count(1)
    page.locator('#wb-groupby').select_option('time')

    # Searching a grouped thread's title still finds its group card.
    page.locator('#wb-search').fill('已入群运行中')
    expect(thread_rows).to_have_count(0)
    expect(group_rows).to_have_count(1)
    page.locator('#wb-search-clear').click()

    # Manual group picker still lists all threads so grouped ones remain pickable.
    page.locator('.wb-rail [data-action=open-new-group]').click()
    expect(page.locator('#wb-form-group .wb-ge-result')).to_have_count(3)
    page.locator('#wb-form-group [data-action=close-modal]').first.click()

    # Reload preserves the saved localStorage preference.
    page.add_init_script(fixture + DESKTOP)
    page.goto((ROOT / 'kh-link-desktop/src/index.html').as_uri())
    page.evaluate("KhProfiles.navigate('workbench')")
    page.evaluate("KhWorkbench.reloadIndex()")
    expect(thread_rows).to_have_count(1)
    assert page.evaluate("KhWorkbench.getHideGroupedThreads()") is True

    # Turning the switch OFF restores all standalone threads immediately.
    page.locator('#nav-settings').click()
    expect(toggle).to_be_checked()
    toggle.locator('..').click()
    expect(toggle).not_to_be_checked()
    page.locator('#settings-back').click()
    expect(thread_rows).to_have_count(3)
    page.close()

    # Mobile WebView bridge parity.
    mobile_page = browser.new_page(viewport={'width': 360, 'height': 740}, is_mobile=True, has_touch=True)
    mobile_page.route(ORIGIN + '**', serve)
    mobile_page.add_init_script("localStorage.removeItem('khlink.workbench.hideGroupedThreads');" + fixture + MOBILE)
    mobile_page.goto(ORIGIN + 'mobile.html')
    mobile_page.evaluate("applyWorkbenchTheme({id:'codex',tokens:{}})")
    m_threads = mobile_page.locator('#wb-rail-scroll [data-action=select-thread]')
    m_groups = mobile_page.locator('#wb-rail-scroll [data-action=select-group]')
    expect(m_threads).to_have_count(3)
    expect(m_groups).to_have_count(1)
    mobile_page.evaluate("KhWorkbench.setHideGroupedThreads(true)")
    expect(m_threads).to_have_count(1)
    expect(m_groups).to_have_count(1)
    mobile_page.evaluate("KhWorkbench.setHideGroupedThreads(false)")
    expect(m_threads).to_have_count(3)
    mobile_page.close()
    print('desktop & mobile hide-grouped-threads setting PASS', flush=True)


def verify_collapsible_project_groups(browser):
    """Both mobile (all skins) and desktop support collapsible project-directory grouping with persisted state and search auto-expand."""
    fixture = """
const threads = [
  {id:'p1',title:'接口重构',backend:'codex',cwd:'I:/work/alpha',updatedAt:4000},
  {id:'p2',title:'日志排查',backend:'claude',cwd:'I:/work/alpha',updatedAt:3000},
  {id:'p3',title:'页面样式',backend:'antigravity',cwd:'I:/work/beta',updatedAt:2000},
];
window.testRequest = async (method, path) => {
  if (path === '/workbench/bootstrap') return {storageScope:'pc',workspace:'I:/work/alpha',threads,groups:[],seq:1};
  if (path === '/workbench/groups') return {storageScope:'pc',groups:[]};
  if (path.startsWith('/workbench/events')) return new Promise(() => {});
  return {items:[]};
};
"""
    for skin in ('desktop', 'codex', 'minimal', 'wechat'):
        mobile = skin != 'desktop'
        page = browser.new_page(viewport={'width': 360 if mobile else 1240, 'height': 780}, is_mobile=mobile, has_touch=mobile)
        page.add_init_script(fixture + (MOBILE if mobile else DESKTOP))
        if mobile:
            page.route(ORIGIN + '**', serve)
            page.goto(ORIGIN + 'mobile.html')
            page.evaluate('id=>applyWorkbenchTheme({id,tokens:{}})', skin)
        else:
            page.goto((ROOT / 'kh-link-desktop/src/index.html').as_uri())
            page.evaluate("KhProfiles.navigate('workbench')")
        page.evaluate("KhWorkbench.reloadIndex()")

        page.locator('#wb-groupby').select_option('project')
        alpha = page.locator('.wb-project-bucket[data-project="alpha"]')
        beta = page.locator('.wb-project-bucket[data-project="beta"]')
        expect(alpha).to_have_attribute('open', '')
        expect(beta).to_have_attribute('open', '')
        expect(alpha.locator('[data-action=select-thread]')).to_have_count(2)
        expect(beta.locator('[data-action=select-thread]')).to_have_count(1)

        # Clicking the project header collapses it and hides its threads; beta stays open.
        alpha.locator(':scope > summary').click()
        expect(alpha).not_to_have_attribute('open', '')
        expect(alpha.locator('[data-action=select-thread][data-id=p1]')).not_to_be_visible()
        expect(beta.locator('[data-action=select-thread][data-id=p3]')).to_be_visible()

        # Live reload keeps alpha collapsed.
        page.evaluate("KhWorkbench.reloadIndex()")
        expect(alpha).not_to_have_attribute('open', '')
        expect(beta).to_have_attribute('open', '')

        # Searching auto-expands matching collapsed project so search hits are never hidden.
        if mobile:
            page.evaluate("KhMobileWorkbench.openListAction('search')")
        page.locator('#wb-search').fill('接口重构')
        expect(alpha).to_have_attribute('open', '')
        expect(alpha.locator('[data-action=select-thread][data-id=p1]')).to_be_visible()
        page.locator('#wb-search').fill('')
        expect(alpha).not_to_have_attribute('open', '')

        # Clicking header again re-expands alpha.
        alpha.locator(':scope > summary').click()
        expect(alpha).to_have_attribute('open', '')
        expect(alpha.locator('[data-action=select-thread][data-id=p1]')).to_be_visible()
        page.close()
    print('desktop & mobile collapsible project-directory grouping PASS', flush=True)


if __name__ == '__main__':
    with sync_playwright() as playwright:
        browser=playwright.chromium.launch(channel='msedge')
        for skin in ('desktop','codex','minimal','wechat'):
            verify(browser, skin)
        verify_desktop_stable_time_buckets(browser)
        verify_mobile_minute_order(browser)
        verify_hide_grouped_threads(browser)
        verify_collapsible_project_groups(browser)
        browser.close()

