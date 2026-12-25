"""The phone workbench sets a reply, title bar and input row as the native conversation does."""
from playwright.sync_api import expect, sync_playwright

from workbench_task_list import CHECKLISTS, enter

REPLY = '\n'.join(['**结论**', '', '- 第一条说明', '- 第二条说明', '', '1. 先核对', '2. 再写报告', '',
                   '数据在[报告.md](I:/lab/报告.md)（`I:/lab/research/很长的目录/报告.md`）第五节。'])


def verify(browser, skin):
    page = browser.new_page(viewport={'width': 361, 'height': 800}, is_mobile=True, has_touch=True, reduced_motion='reduce')
    enter(page, skin, CHECKLISTS)
    page.locator('.wb-rail [data-action=select-thread][data-id=editor]').first.click()
    bubble = page.locator('#wb-stream .is-agent .wb-msg-bubble').last
    expect(bubble).to_be_visible()
    bubble.evaluate('(e, md) => { e.innerHTML = KhWorkbenchMd.renderMarkdown(md); }', REPLY)
    style = lambda selector, name: bubble.locator(selector).first.evaluate('(e, n) => getComputedStyle(e)[n]', name)
    assert bubble.evaluate('e => getComputedStyle(e).fontSize') == '14px'
    assert bubble.evaluate('e => getComputedStyle(e).lineHeight') == ('22px' if skin == 'codex' else '20px')
    assert style('.wb-list', 'paddingInlineStart') == '9px'
    assert style('.wb-olist', 'listStyleType') == 'decimal'
    # Both file links run on in the sentence instead of taking lines of their own.
    links = bubble.locator('[data-open-path] > span')
    expect(links).to_have_count(2)
    assert links.first.evaluate('e => getComputedStyle(e).display') == 'inline'
    model = page.locator('#wb-composer-bar .wb-cbar-model')
    title = page.locator('.mobile-head-center')
    if skin == 'wechat':
        expect(model).to_be_hidden()
        expect(page.locator('#mobile-head-sub')).to_be_hidden()
        title.click()
        expect(model).to_be_visible()
        expect(page.locator('#mobile-head-sub')).to_be_visible()
        expect(title).to_have_attribute('aria-expanded', 'true')
        title.click()
        expect(model).to_be_hidden()
        width = page.evaluate('innerWidth')
        for card in page.locator('#wb-stream .m-task').all():
            box = card.bounding_box()
            assert box['x'] >= 46 and box['x'] + box['width'] <= width - 8, box
    else:
        expect(model).to_be_visible()
    page.close()
    print('PASS', skin, 'reply text, lists, file links, title bar and input row', flush=True)


if __name__ == '__main__':
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch(channel='msedge', args=['--disable-gpu'])
        for skin in ('wechat', 'minimal', 'codex'):
            verify(browser, skin)
        browser.close()
