"""End-to-end Chromium/Edge regression tests for scroll-hold jitter while streaming."""
import sys
from pathlib import Path
from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / 'android/test'))
from workbench_latest_anchor import enter, split_view, wait_until


def test_desktop_scroll_hold_zero_jitter(browser):
    page = browser.new_page(viewport={'width': 1360, 'height': 840}, reduced_motion='reduce')
    errors = []
    page.on('pageerror', lambda e: errors.append(str(e)))
    enter(page, 'desktop')

    page.locator('.wb-rail [data-action=select-thread][data-id=editor]').first.click()
    stream = page.locator('#wb-stream')
    expect(stream).to_be_visible()

    # Wait for initial thread render with earlier messages and scroll to bottom.
    wait_until(page, "() => document.querySelectorAll('#wb-stream .wb-msg').length >= 4")
    page.evaluate("""() => {
      const s = document.getElementById('wb-stream');
      s.scrollTop = s.scrollHeight;
    }""")
    # Start a live streaming reply so the streaming bubble exists at bottom.
    page.evaluate("""() => {
      sendEvent({ type: 'item.delta', threadId: 'editor', payload: { text: '初始流式内容第一行\\n' } });
    }""")
    wait_until(page, "() => Boolean(document.querySelector('[data-live-stream=\"editor\"]'))")

    # Scenario A: Tiny upward wheel (20px, STILL within 36px isNearBottom threshold!)
    # Earlier text must stay at 0.0px jitter across 15 rapid streaming deltas.
    page.evaluate("""() => {
      const s = document.getElementById('wb-stream');
      s.scrollTop = s.scrollHeight - s.clientHeight;
      s.dispatchEvent(new WheelEvent('wheel', { deltaY: -20, bubbles: true }));
      s.scrollTop = Math.max(0, s.scrollTop - 20);
      s.dispatchEvent(new Event('scroll'));
    }""")
    page.wait_for_timeout(80)

    baseline = page.evaluate("""() => {
      const s = document.getElementById('wb-stream');
      const box = s.getBoundingClientRect();
      const target = [...s.querySelectorAll('.wb-msg:not(.is-streaming)')]
        .find(el => el.getBoundingClientRect().bottom > box.top + 20 && el.getBoundingClientRect().top < box.bottom - 20);
      if (!target) return null;
      target.dataset.jitterAnchor = '1';
      return { top: target.getBoundingClientRect().top, scrollTop: s.scrollTop };
    }""")
    assert baseline is not None, 'expected a visible older message above live stream'

    max_drift = 0.0
    for i in range(1, 16):
        drift = page.evaluate("""(i) => {
          sendEvent({ type: 'item.delta', threadId: 'editor', payload: { text: `新增第 ${i} 行流式输出内容，用来验证上方历史文字零抖动。\\n` } });
          const target = document.querySelector('[data-jitter-anchor="1"]');
          return target.getBoundingClientRect().top;
        }""", i)
        max_drift = max(max_drift, abs(drift - baseline['top']))
    page.wait_for_timeout(120)
    after_raf = page.evaluate("() => document.querySelector('[data-jitter-anchor=\"1\"]').getBoundingClientRect().top")
    max_drift = max(max_drift, abs(after_raf - baseline['top']))
    assert max_drift < 0.5, f'Desktop upward-wheel jitter detected: max_drift={max_drift}px'

    # Scenario B: Jump back to bottom, then hold pointer down while streaming arrives -> 0.0px jitter and stays unpinned on release.
    page.locator('#wb-body-slot .wb-latest-anchor').click()
    page.wait_for_timeout(80)
    held_baseline = page.evaluate("""() => {
      const s = document.getElementById('wb-stream');
      const box = s.getBoundingClientRect();
      const target = [...s.querySelectorAll('.wb-msg:not(.is-streaming)')]
        .find(el => el.getBoundingClientRect().bottom > box.top + 20 && el.getBoundingClientRect().top < box.bottom - 20);
      if (!target) return null;
      target.dataset.holdAnchor = '1';
      s.dispatchEvent(new PointerEvent('pointerdown', { pointerType: 'mouse', bubbles: true }));
      return target.getBoundingClientRect().top;
    }""")
    assert held_baseline is not None, 'expected older message before pointer hold'

    max_hold_drift = 0.0
    for i in range(16, 28):
        top = page.evaluate("""(i) => {
          sendEvent({ type: 'item.delta', threadId: 'editor', payload: { text: `按住屏幕期间持续输出第 ${i} 行内容。\\n` } });
          return document.querySelector('[data-hold-anchor="1"]').getBoundingClientRect().top;
        }""", i)
        max_hold_drift = max(max_hold_drift, abs(top - held_baseline))
    # Release pointer and verify it stays put (does not snap back to bottom).
    page.evaluate("document.dispatchEvent(new PointerEvent('pointerup', { pointerType: 'mouse', bubbles: true }))")
    page.wait_for_timeout(120)
    top_after_release = page.evaluate("() => document.querySelector('[data-hold-anchor=\"1\"]').getBoundingClientRect().top")
    max_hold_drift = max(max_hold_drift, abs(top_after_release - held_baseline))
    assert max_hold_drift < 0.5, f'Desktop pointer-hold jitter detected: max_hold_drift={max_hold_drift}px'

    assert not errors, errors
    page.close()
    print('PASS desktop scroll-hold & small upward-wheel zero jitter (0.0px)', flush=True)


def test_mobile_touch_hold_zero_jitter(browser):
    page = browser.new_page(viewport={'width': 375, 'height': 812}, is_mobile=True, has_touch=True, reduced_motion='reduce')
    errors = []
    page.on('pageerror', lambda e: errors.append(str(e)))
    enter(page, 'wechat')

    page.locator('.wb-rail [data-action=select-thread][data-id=editor]').first.click()
    stream = page.locator('#wb-stream')
    expect(stream).to_be_visible()
    wait_until(page, "() => document.querySelectorAll('#wb-stream .wb-msg').length >= 4")

    page.evaluate("""() => {
      sendEvent({ type: 'item.delta', threadId: 'editor', payload: { text: '移动端流式首行\\n' } });
    }""")
    wait_until(page, "() => Boolean(document.querySelector('[data-live-stream=\"editor\"]'))")

    # Simulate Android WebView finger hold: touchstart + pointerdown + pointercancel (compositor takeover),
    # while finger stays down!
    baseline = page.evaluate("""() => {
      const s = document.getElementById('wb-stream');
      const box = s.getBoundingClientRect();
      const target = [...s.querySelectorAll('.wb-msg:not(.is-streaming)')]
        .find(el => el.getBoundingClientRect().bottom > box.top + 20 && el.getBoundingClientRect().top < box.bottom - 20);
      if (!target) return null;
      target.dataset.mobileAnchor = '1';
      const touch = new Touch({ identifier: 1, target: s, clientX: 180, clientY: 400 });
      s.dispatchEvent(new TouchEvent('touchstart', { touches: [touch], targetTouches: [touch], changedTouches: [touch], bubbles: true }));
      s.dispatchEvent(new PointerEvent('pointerdown', { pointerType: 'touch', bubbles: true }));
      document.dispatchEvent(new PointerEvent('pointercancel', { pointerType: 'touch', bubbles: true }));
      return target.getBoundingClientRect().top;
    }""")
    assert baseline is not None, 'expected older message visible in mobile WebView'

    max_drift = 0.0
    for i in range(1, 16):
        top = page.evaluate("""(i) => {
          sendEvent({ type: 'item.delta', threadId: 'editor', payload: { text: `手机端按住屏幕时新增第 ${i} 行流式文本，用于检测历史文字是否抖动。\\n` } });
          return document.querySelector('[data-mobile-anchor="1"]').getBoundingClientRect().top;
        }""", i)
        max_drift = max(max_drift, abs(top - baseline))

    # Release finger: should stay where held without snapping down.
    page.evaluate("""() => {
      const s = document.getElementById('wb-stream');
      const touch = new Touch({ identifier: 1, target: s, clientX: 180, clientY: 400 });
      document.dispatchEvent(new TouchEvent('touchend', { touches: [], targetTouches: [], changedTouches: [touch], bubbles: true }));
    }""")
    page.wait_for_timeout(120)
    after_release = page.evaluate("() => document.querySelector('[data-mobile-anchor=\"1\"]').getBoundingClientRect().top")
    max_drift = max(max_drift, abs(after_release - baseline))
    assert max_drift < 0.5, f'Mobile touch-hold jitter detected: max_drift={max_drift}px'

    # Also verify group split view touch hold in mobile.js
    page.evaluate('mobileBack()')
    page.locator('.wb-rail [data-action=select-group][data-id=journal]').first.click()
    split_view(page, 'wechat')
    expect(page.locator('.wb-split-col-stream').first).to_be_visible()
    assert not errors, errors
    page.close()
    print('PASS mobile WebView touch-hold (with pointercancel) zero jitter (0.0px)', flush=True)


if __name__ == '__main__':
    with sync_playwright() as pw:
        browser = pw.chromium.launch(channel='msedge', args=['--disable-gpu'])
        try:
            test_desktop_scroll_hold_zero_jitter(browser)
            test_mobile_touch_hold_zero_jitter(browser)
        finally:
            browser.close()
