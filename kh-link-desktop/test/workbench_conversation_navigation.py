"""Desktop draft expansion and direct jumps in single, merged and parallel readers."""
from pathlib import Path
import sys

from playwright.sync_api import expect, sync_playwright

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / 'android/test'))
from workbench_latest_anchor import enter, split_view

MESSAGES = """
for (const id of ids) {
  for (let turn=0;turn<5;turn++) {
    append(id,'userMessage',id+' 的第 '+turn+' 条说明');
    for (let reply=0;reply<8;reply++) append(id,'agentMessage','这是解释和检查记录 '+reply+'。');
  }
}
"""


def height(element):
    return element.evaluate('element => element.clientHeight')


def verify_follow_during_growth(composer, initially_at_bottom):
    result = composer.evaluate("""async (field, following) => {
        const pane = field.closest('.wb-member-window');
        const reader = pane?.querySelector('.wb-split-col-stream') || document.getElementById('wb-stream');
        const box = field.closest('.wb-composer-box, .wb-pane-compose-box');
        const originalTransition = box.style.transition;
        const originalPadding = box.style.paddingTop;
        const initialPadding = parseFloat(getComputedStyle(box).paddingTop);
        const nextFrame = () => new Promise(requestAnimationFrame);
        reader.scrollTop = reader.scrollHeight - reader.clientHeight - (following ? 0 : 24);
        await nextFrame();
        await nextFrame();
        const initialTop = reader.scrollTop;
        const initialHeight = reader.clientHeight;
        const samples = [];
        const probe = new ResizeObserver(() => {
            if (reader.clientHeight < initialHeight) samples.push(reader.scrollHeight - reader.clientHeight - reader.scrollTop);
        });
        probe.observe(reader);
        box.style.transition = 'padding-top 220ms linear';
        box.style.setProperty('transition-duration', '220ms', 'important');
        box.style.paddingTop = (initialPadding + 64) + 'px';
        field.value = '第一行\\n第二行\\n第三行\\n第四行';
        field.dispatchEvent(new Event('input', { bubbles: true }));
        const deadline = performance.now() + 340;
        while (performance.now() < deadline) await nextFrame();
        probe.disconnect();
        const result = {
            peakGap: Math.max(0, ...samples),
            samples: samples.length,
            heightDelta: initialHeight - reader.clientHeight,
            distanceMoved: Math.abs(reader.scrollTop - initialTop),
            finalGap: reader.scrollHeight - reader.clientHeight - reader.scrollTop,
        };
        box.style.transition = 'none';
        box.style.removeProperty('transition-duration');
        box.style.paddingTop = originalPadding;
        field.value = '';
        field.dispatchEvent(new Event('input', { bubbles: true }));
        await nextFrame();
        await nextFrame();
        box.style.transition = originalTransition;
        return result;
    }""", initially_at_bottom)
    assert result['heightDelta'] >= 64 and result['samples'] >= 3, result
    if initially_at_bottom:
        assert result['peakGap'] <= 5 and result['finalGap'] <= 3, result
    else:
        assert result['distanceMoved'] <= 2 and result['finalGap'] >= 24, result


def verify_reader(reader, composer, first, last, pane=False):
    rail = reader.locator('xpath=following-sibling::*[1]').get_by_role('navigation', name='跳转到用户消息')
    link = rail.get_by_role('button', name=first)
    expect(link).to_be_visible()
    link.click()
    message = reader.get_by_text(first.split('，')[-1], exact=True)
    assert message.evaluate('node => Math.abs(node.closest("article").getBoundingClientRect().top - node.closest("#wb-stream,.wb-split-col-stream").getBoundingClientRect().top) < 24')
    link.press('ArrowDown')
    assert rail.locator('button:focus').evaluate('node => node.previousElementSibling?.getAttribute("aria-label")') == first
    expect(rail.get_by_role('button', name=last)).to_be_visible()
    last_link = rail.get_by_role('button', name=last)
    last_link.click()
    expect(last_link).to_have_attribute('aria-current', 'location')
    position = reader.evaluate('node => node.scrollTop')
    single_line = height(composer)
    selector = '.wb-pane-input:focus' if pane else '#wb-composer-input'
    composer.fill('\n'.join('验收多行输入' for _ in range(5)))
    composer.page.wait_for_function(
        '([selector, base])=>document.querySelector(selector)?.clientHeight > base',
        arg=[selector, single_line], timeout=4000)
    padded = height(composer)
    assert padded >= single_line + (55 if pane else 40), (single_line, padded)
    composer.fill(('粘贴较长一段文字检查输入框上限。' * 10 + '\n') * 32)
    assert height(composer) <= (132 if pane else 200)
    assert composer.evaluate('node => node.scrollHeight > node.clientHeight && getComputedStyle(node).overflowY === "auto"')
    composer.fill('')
    composer.page.wait_for_function(
        '([selector, base])=>document.querySelector(selector)?.clientHeight === base',
        arg=[selector, single_line], timeout=4000)
    assert abs(reader.evaluate('node => node.scrollTop') - position) < 24
    reader.evaluate('node => { node.scrollTop = node.scrollHeight }')
    composer.fill('第一行\n第二行\n第三行\n第四行')
    composer.page.wait_for_function(
        '([selector, base])=>document.querySelector(selector)?.clientHeight > base',
        arg=[selector, single_line], timeout=4000)
    reader.page.wait_for_function(
        '''([selector, id])=>{
            const node = id ? document.querySelector(`.wb-split-col-stream[data-reader="${id}"]`) : document.querySelector(selector);
            return node && node.scrollHeight - node.clientHeight - node.scrollTop < 3;
        }''',
        arg=['#wb-stream', reader.get_attribute('data-reader') if pane else None], timeout=4000)
    composer.fill('')
    composer.page.wait_for_function(
        '([selector, base])=>document.querySelector(selector)?.clientHeight === base',
        arg=[selector, single_line], timeout=4000)
    verify_follow_during_growth(composer, initially_at_bottom=True)
    verify_follow_during_growth(composer, initially_at_bottom=False)


if __name__ == '__main__':
    with sync_playwright() as manager:
        browser = manager.chromium.launch(channel='msedge')
        for width in (880, 1440):
            page = browser.new_page(viewport={'width': width, 'height': 850}, reduced_motion='reduce')
            errors = []
            page.on('pageerror', lambda error: errors.append(str(error)))
            page.set_default_timeout(10000)
            enter(page, 'desktop', MESSAGES)
            page.locator('.wb-rail [data-action=select-thread][data-id=editor]').first.click()
            verify_reader(page.locator('#wb-stream'), page.locator('#wb-composer-input'),
                          '第 2 条用户消息，editor 的第 0 条说明', '第 6 条用户消息，editor 的第 4 条说明')
            page.locator('.wb-rail [data-action=select-group][data-id=journal] .wb-row-title').first.click()
            expect(page.locator('#wb-stage')).to_have_attribute('data-group-id', 'journal')
            verify_reader(page.locator('#wb-stream'), page.locator('#wb-composer-input'),
                          '第 3 条用户消息，editor 的第 0 条说明', '第 12 条用户消息，reviewer 的第 4 条说明')
            split_view(page, 'desktop')
            panes = page.locator('.wb-member-window')
            expect(panes).to_have_count(2)
            for member in ('editor', 'reviewer'):
                pane = page.locator(f'.wb-member-window[data-source-thread="{member}"]')
                verify_reader(pane.locator('.wb-split-col-stream'), pane.locator('.wb-pane-input'),
                              f'第 2 条用户消息，{member} 的第 0 条说明', f'第 6 条用户消息，{member} 的第 4 条说明', pane=True)
            assert not errors, errors
            print(f'PASS desktop {width}px single, merged and parallel conversation navigation and draft expansion', flush=True)
            if len(sys.argv) > 1:
                composer = panes.last.locator('.wb-pane-input')
                composer.fill('请核对图片与原说明。\n逐项标出需要修改的位置。\n最后整理一份验收结果。')
                page.wait_for_function("document.querySelector('.wb-pane-input:focus')?.clientHeight > 54")
                page.screenshot(path=Path(sys.argv[1]) / f'conversation-{width}.png', animations='disabled')
            page.close()
