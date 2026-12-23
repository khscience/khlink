"""Exercise real touch arbitration in the aggregate rail using Chromium touch input."""
import re
from playwright.sync_api import expect, sync_playwright
from workbench_list_search import BRIDGE, ORIGIN, serve


def exercise(page, skin):
    page.route(ORIGIN + '**', serve)
    page.add_init_script(BRIDGE + """
        for(let i=0;i<18;i++) groups.push({id:'g'+i,name:'验证群 '+i,members:[],updatedAt:1700001000000-i*1000});
    """)
    page.goto(ORIGIN + 'mobile.html')
    page.evaluate('id=>applyWorkbenchTheme({id,tokens:{}})', skin)
    rail = page.locator('#wb-rail-scroll')
    page.locator('[data-action=set-filter][data-filter=groups]').click()
    source = rail.locator('[data-rail-key="group:g0"]')
    target = rail.locator('[data-rail-key="group:g2"]')
    expect(source).to_be_visible()
    # Check dispatch identity without asking an actual agent to rename or archive anything.
    page.evaluate("window.actions=[];KhWorkbench.railAction=(key,verb)=>actions.push([key,verb])")
    cdp = page.context.new_cdp_session(page)

    def touch(kind, x=0, y=0):
        points = [] if kind in ('End', 'Cancel') else [dict(x=x, y=y)]
        cdp.send('Input.dispatchTouchEvent', dict(type='touch' + kind, touchPoints=points))

    def center(row):
        rect = row.bounding_box()
        return int(rect['x'] + rect['width'] * .69), int(rect['y'] + rect['height'] / 2)

    def swipe(row):
        x, y = center(row)
        touch('Start', x, y)
        for distance in (18, 55, 115, 157):
            touch('Move', x - distance, y)
        touch('End')
        expect(rail.locator('[data-rail-verb=archive]')).to_be_visible()
        page.wait_for_timeout(155)

    verbs = rail.locator('.m-rail-swipe-actions button')
    for verb in ('pin', 'rename', 'archive'):
        swipe(source)
        expect(verbs).to_have_text(['置顶', '重命名', '归档'])
        # Event-driven polling replaces all row elements; the tray must keep its ID.
        page.evaluate('KhWorkbench.refreshRail()')
        rail.locator(f'[data-rail-verb={verb}]').tap()
        expect(verbs).to_have_count(0)
        assert page.evaluate('actions.at(-1)') == ['group:g0', verb]
        assert not page.locator('body').evaluate("e=>e.classList.contains('detail')")
    swipe(source)
    page.evaluate('mobileBack()')
    expect(verbs).to_have_count(0)

    def indices():
        return rail.locator('[data-rail-key]').evaluate_all("els=>els.map(e=>e.dataset.railKey)")

    before = indices()
    x, y = center(source)
    _, target_y = center(target)
    touch('Start', x, y)
    expect(source).to_have_class(re.compile('m-rail-lifted'))
    touch('Move', x, target_y + 4)
    touch('Cancel')
    assert indices() == before
    touch('Start', x, y)
    expect(source).to_have_class(re.compile('m-rail-lifted'))
    for ypos in (y + 12, (y + target_y) // 2 + 4, target_y + 8):
        touch('Move', x, ypos)
    touch('End')
    expect(rail.locator('[data-rail-key]').nth(2)).to_have_attribute('data-rail-key', 'group:g0')
    assert indices()[:3] == ['group:g1', 'group:g2', 'group:g0']
    # A normal vertical flick must scroll, never lift, reorder, or open the tray.
    x, y = center(rail.locator('[data-rail-key]').nth(4))
    touch('Start', x, y)
    for distance in (12, 42, 78, 126):
        touch('Move', x + 2, y - distance)
    touch('End')
    page.wait_for_function("document.querySelector('#wb-rail-scroll').scrollTop > 20")
    assert indices()[:3] == ['group:g1', 'group:g2', 'group:g0']
    expect(verbs).to_have_count(0)
    rail.evaluate('e=>e.scrollTop=0')
    page.locator('[data-action=set-filter][data-filter=all]').click()
    thread = rail.locator('[data-rail-key="thread:case-0"]')
    thread.scroll_into_view_if_needed()
    swipe(thread)
    rail.locator('[data-rail-verb=pin]').tap()
    assert page.evaluate('actions.at(-1)') == ['thread:case-0', 'pin']
    cdp.detach()


if __name__ == '__main__':
    with sync_playwright() as pw:
        browser = pw.chromium.launch(channel='msedge')
        for skin in ('codex', 'minimal', 'wechat'):
            page = browser.new_page(viewport=dict(width=345, height=735), is_mobile=True, has_touch=True)
            exercise(page, skin)
            print('PASS', skin, 'swipe actions, refresh, back, drag, cancel, vertical scrolling', flush=True)
            page.close()
        browser.close()
