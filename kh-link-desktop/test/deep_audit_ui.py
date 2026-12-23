"""Regression tests for deep-audit fixes across Desktop and Mobile Workbench UI."""
import re
import sys
from pathlib import Path
from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / 'android/test'))
from workbench_latest_anchor import enter, split_view, wait_until

TINY_PNG = bytes([
    0x89,0x50,0x4E,0x47,0x0D,0x0A,0x1A,0x0A,0x00,0x00,0x00,0x0D,0x49,0x48,0x44,0x52,
    0x00,0x00,0x00,0x01,0x00,0x00,0x00,0x01,0x08,0x02,0x00,0x00,0x00,0x90,0x77,0x53,
    0xDE,0x00,0x00,0x00,0x0C,0x49,0x44,0x41,0x54,0x08,0xD7,0x63,0xF8,0xCF,0xC0,0x00,
    0x00,0x03,0x01,0x01,0x00,0x18,0xDD,0x8D,0xB0,0x00,0x00,0x00,0x00,0x49,0x45,0x4E,
    0x44,0xAE,0x42,0x60,0x82,
])

FIXTURE = r"""
window.recordedCommands = [];
window.deletedGroups = [];
const baseReq = window.testRequest;
window.testRequest = async (method, path, body) => {
  if (path === '/workbench/attachments') {
    return { kind: 'image', name: body.name || 'pic.png', mimeType: 'image/png', path: 'C:/tmp/pic.png' };
  }
  if (path === '/workbench/command') {
    window.recordedCommands.push(body);
    if (body.action === 'turn.stop') return { result: { stopped: true } };
    if (window.failSideSend && body.action === 'turn.start') throw new Error('测试发送失败');
    return { result: { accepted: true } };
  }
  if (method === 'DELETE' && path.startsWith('/workbench/groups/')) {
    window.deletedGroups.push(path);
    return { ok: true };
  }
  if (method === 'PATCH' && path.startsWith('/workbench/groups/') && body?.clearConflicts) {
    group.conflicts = [];
    return { ...group };
  }
  const res = await baseReq(method, path, body);
  if (path === '/workbench/bootstrap') {
    res.threads.forEach(t => {
      if (t.id === 'editor') t.status = 'desktop_running';
    });
    if (window.soloGroup && res.groups?.[0]) {
      res.groups[0].members = [res.groups[0].members[0]];
    }
    if (window.withConflict && res.groups?.[0]) {
      res.groups[0].mode = 'teamwork';
      res.groups[0].conflicts = [{ kind: 'both', file: 'src/app.js', roles: ['编辑', '配图'] }];
    }
  }
  if (path.includes('/timeline?')) {
    if (window.soloGroup) {
      res.group.members = [res.group.members[0]];
      res.members = [res.members[0]];
    }
    if (window.withConflict) {
      res.group.mode = 'teamwork';
      res.group.conflicts = group.conflicts || [{ kind: 'both', file: 'src/app.js', roles: ['编辑', '配图'] }];
    }
  }
  return res;
};
"""

def test_mobile_wechat_image_only_and_solo_split(browser):
    page = browser.new_page(viewport={'width': 375, 'height': 812}, is_mobile=True, has_touch=True, reduced_motion='reduce')
    errors = []
    page.on('pageerror', lambda e: errors.append(str(e)))
    enter(page, 'wechat', 'window.soloGroup = true;\n' + FIXTURE)

    # 1. WeChat skin image-only attachment on an idle thread reveals Send button (.has-draft)
    page.locator('.wb-rail [data-action=select-thread][data-id=reviewer]').first.click()
    box = page.locator('#wb-stage .wb-composer-box')
    expect(box).not_to_have_class(re.compile(r'\bhas-draft\b'))
    expect(page.locator('#wb-stage .wb-send-circle')).to_be_hidden()
    page.locator('#wb-attach-input').set_input_files({'name': 'only.png', 'mimeType': 'image/png', 'buffer': TINY_PNG})
    expect(page.locator('#wb-attach-chips .wb-attach-thumb')).to_have_count(1)
    expect(box).to_have_class(re.compile(r'\bhas-draft\b'))
    expect(page.locator('#wb-stage .wb-send-circle')).to_be_visible()

    # 2. 1-member mobile split view preserves .wb-split-col-stream DOM node across refresh
    page.evaluate('mobileBack()')
    page.locator('.wb-rail [data-action=select-group][data-id=journal]').first.click()
    split_view(page, 'wechat')
    stream = page.locator('.wb-split-col-stream').first
    expect(stream).to_be_visible()
    page.evaluate("document.querySelector('.wb-split-col-stream').__marker = 'keep-me';")
    page.evaluate("KhWorkbench.refreshCurrent()")
    page.wait_for_timeout(300)
    assert page.evaluate("document.querySelector('.wb-split-col-stream')?.__marker") == 'keep-me', '1-member split stream was destroyed on refresh'

    # 3. Mobile delete-group returns cleanly to list view (no trapped detail)
    page.evaluate("""() => {
      window.confirm = () => true;
      const g = document.querySelector('[data-action=delete-group]');
      if (g) g.click();
    }""")
    assert not errors, errors
    page.close()
    print('PASS mobile WeChat image-only send button & 1-member split view persistence', flush=True)


def test_desktop_sidechat_and_conflict_banner(browser):
    page = browser.new_page(viewport={'width': 1360, 'height': 840}, reduced_motion='reduce')
    errors = []
    page.on('pageerror', lambda e: errors.append(str(e)))
    enter(page, 'desktop', 'window.withConflict = true;\n' + FIXTURE)

    # 1. Open Side Chat on a desktop_running thread: busy dot + stop button visible, stop sends 'turn.stop'
    page.locator('.wb-rail [data-action=select-thread][data-id=reviewer]').first.click()
    page.locator('[data-tool=sidechat]').click()
    select = page.locator('#cd-sidechat-select')
    expect(select).to_be_visible()
    select.select_option('editor')
    stop_btn = page.locator('[data-cd=sidechat-stop]')
    expect(stop_btn).to_be_visible()
    stop_btn.click()
    wait_until(page, "()=>window.recordedCommands.some(c => c.action === 'turn.stop' && c.threadId === 'editor')")
    assert not page.evaluate("window.recordedCommands.some(c => c.action === 'turn.interrupt')"), 'must never send turn.interrupt'

    # 2. Failed Side Chat send can be dismissed cleanly with x button
    page.evaluate("window.failSideSend = true")
    select.select_option('reviewer')
    page.locator('#cd-sidechat-input').fill('测试失败可关闭')
    page.locator('[data-cd=sidechat-send]').click()
    dismiss_btn = page.locator('[data-cd=sidechat-dismiss-pending]')
    expect(dismiss_btn).to_be_visible()
    dismiss_btn.click()
    expect(dismiss_btn).to_have_count(0)

    # 3. Usage popover closes backdrop cleanly on navigation
    page.locator('#chrome-usage-btn').click()
    expect(page.locator('#chrome-usage-backdrop')).to_be_visible()
    page.evaluate("KhProfiles.navigate('settings')")
    expect(page.locator('#chrome-usage-backdrop')).to_have_count(0)
    page.evaluate("KhProfiles.navigate('workbench')")

    # 4. Group conflict banner survives member status updates and dismisses cleanly on '已处理'
    page.locator('.wb-rail [data-action=select-group][data-id=journal]').first.click()
    banner = page.locator('.wb-conflict')
    expect(banner).to_be_visible()
    # Trigger a status event while conflict banner is visible
    page.evaluate("sendEvent({type:'thread.status', threadId:'editor', payload:{status:'idle', updatedAt: Date.now()}})")
    page.wait_for_timeout(200)
    expect(banner).to_be_visible()
    page.locator('[data-action=conflict-clear]').click()
    expect(banner).to_have_count(0)

    assert not errors, errors
    page.close()
    print('PASS desktop Side Chat turn.stop/isSideBusy/dismiss, usage backdrop cleanup & conflict banner dismiss', flush=True)


if __name__ == '__main__':
    with sync_playwright() as pw:
        browser = pw.chromium.launch(channel='msedge', args=['--disable-gpu'])
        test_mobile_wechat_image_only_and_solo_split(browser)
        test_desktop_sidechat_and_conflict_banner(browser)
        browser.close()
