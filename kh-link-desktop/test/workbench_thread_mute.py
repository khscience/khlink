"""Desktop & Mobile Workbench top-right '...' menu mute/unmute suppresses reminders and syncs."""
from pathlib import Path
import sys

from playwright.sync_api import expect, sync_playwright

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / 'android/test'))
from workbench_latest_anchor import enter, wait_until


EXTRA = """
window.muteCalls = [];
const baseRequest = window.testRequest;
window.testRequest = async (method, route, body) => {
    if (method === 'POST' && /^\\/workbench\\/threads\\/[^/]+\\/mute$/.test(route || '')) {
        const threadId = decodeURIComponent(route.split('/')[3]);
        const muted = Boolean(body?.muted);
        window.muteCalls.push({ threadId, muted });
        const t = threads.find(x => x.id === threadId);
        if (t) t.muted = muted;
        const mutedIds = threads.filter(x => x.muted).map(x => x.id);
        return { ok: true, threadId, muted, mutedIds };
    }
    return baseRequest(method, route, body);
};
window.pushMuteEvent = (threadId, muted) => {
    const t = threads.find(x => x.id === threadId);
    if (t) t.muted = muted;
    const mutedThreads = threads.filter(x => x.muted).map(x => x.id);
    sendEvent({ type: 'thread.muted', threadId, payload: { threadId, muted, changedAt: Date.now(), mutedThreads } });
};
"""


def test_desktop(browser):
    page = browser.new_page(viewport={'width': 1440, 'height': 900}, reduced_motion='reduce')
    enter(page, 'desktop', EXTRA)
    wait_until(page, '()=>pollReady()')
    page.evaluate("""() => {
        window.nativeMutedSnapshots = [];
        const origInvoke = window.__TAURI__.core.invoke;
        window.__TAURI__.core.invoke = async (cmd, args) => {
            if (cmd === 'set_muted_threads') {
                window.nativeMutedSnapshots.push(args?.ids || []);
                return { ok: true };
            }
            return origInvoke(cmd, args);
        };
    }""")
    rail = page.locator('#wb-rail-scroll')
    editor = rail.locator('[data-action=select-thread][data-id=editor]')
    reviewer = rail.locator('[data-action=select-thread][data-id=reviewer]')
    done = '.wb-pulse-dot.done[title="已完成"]'

    # 1) Open single thread 'editor', click top-right '...' menu, select '不再提醒更新'.
    editor.click()
    more_btn = page.locator('#wb-stage-head [data-action=thread-more-menu]')
    expect(more_btn).to_be_visible()
    more_btn.click()
    page.locator('.wb-ctx-menu').get_by_role('button', name='不再提醒更新', exact=True).click()

    expect(page.locator('#wb-stage-head .wb-muted-badge')).to_be_visible()
    expect(editor.locator('.wb-muted-badge')).to_be_visible()
    calls = page.evaluate('window.muteCalls')
    assert calls[-1] == {'threadId': 'editor', 'muted': True}, calls
    native_snaps = page.evaluate('window.nativeMutedSnapshots')
    assert native_snaps[-1] == ['editor'], native_snaps

    # 2) While muted, background completion & error on 'editor' do NOT light green/error dots or attention count.
    reviewer.click()
    page.evaluate("changeStatus('editor', 'running')")
    page.evaluate("changeStatus('editor', 'completed')")
    expect(editor.locator(done)).to_have_count(0)
    expect(page.locator('#wb-rail-filters [data-filter=attention] .wb-f-count')).to_have_count(0)

    page.evaluate("changeStatus('editor', 'failed')")
    expect(editor.locator('.wb-pulse-dot.error')).to_have_count(0)

    # 3) Re-open 'editor', click top-right '...', select '开启更新提醒'; new completions light green dot again.
    editor.click()
    more_btn.click()
    page.locator('.wb-ctx-menu').get_by_role('button', name='开启更新提醒', exact=True).click()
    expect(page.locator('#wb-stage-head .wb-muted-badge')).to_have_count(0)
    expect(editor.locator('.wb-muted-badge')).to_have_count(0)
    calls = page.evaluate('window.muteCalls')
    assert calls[-1] == {'threadId': 'editor', 'muted': False}, calls

    reviewer.click()
    page.evaluate("changeStatus('editor', 'running')")
    page.evaluate("changeStatus('editor', 'completed')")
    expect(editor.locator(done)).to_be_visible()

    # 4) Live SSE 'thread.muted' event from phone immediately clears active green dot and adds muted badge.
    page.evaluate("pushMuteEvent('editor', true)")
    expect(editor.locator(done)).to_have_count(0)
    expect(editor.locator('.wb-muted-badge')).to_be_visible()

    # 5) Rail context menu also offers unmuting.
    editor.click(button='right')
    page.locator('.wb-ctx-menu').get_by_role('button', name='开启更新提醒', exact=True).click()
    expect(editor.locator('.wb-muted-badge')).to_have_count(0)
    page.close()


def test_mobile_workbench(browser):
    page = browser.new_page(viewport={'width': 412, 'height': 915}, reduced_motion='reduce')
    enter(page, 'wechat', EXTRA)
    wait_until(page, '()=>pollReady()')
    page.evaluate("""() => {
        window.androidMuteCalls = [];
        window.KhAndroid.setThreadMuted = (id, muted) => window.androidMuteCalls.push({ id, muted });
    }""")
    rail = page.locator('#wb-rail-scroll')
    editor = rail.locator('[data-action=select-thread][data-id=editor]')
    editor.click()
    expect(page.locator('#mobile-more')).to_be_visible()
    page.locator('#mobile-more').click()
    page.locator('#mobile-sheet-root').get_by_role('button', name='不再提醒更新', exact=True).click()

    expect(page.locator('#mobile-head-sub')).to_contain_text('已关闭提醒')
    android_calls = page.evaluate('window.androidMuteCalls')
    assert android_calls[-1] == {'id': 'editor', 'muted': True}, android_calls

    page.locator('#mobile-more').click()
    page.locator('#mobile-sheet-root').get_by_role('button', name='开启更新提醒', exact=True).click()
    expect(page.locator('#mobile-head-sub')).not_to_contain_text('已关闭提醒')
    android_calls = page.evaluate('window.androidMuteCalls')
    assert android_calls[-1] == {'id': 'editor', 'muted': False}, android_calls
    page.close()


with sync_playwright() as manager:
    browser = manager.chromium.launch(channel='msedge')
    test_desktop(browser)
    test_mobile_workbench(browser)
    browser.close()
    print('PASS desktop & mobile workbench thread mute/unmute, SSE sync, and reminder suppression')
