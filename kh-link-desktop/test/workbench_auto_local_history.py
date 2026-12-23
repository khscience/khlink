"""Open a conversation with sparse text and automatically backfill from the local connector."""
from pathlib import Path
import sys

from playwright.sync_api import expect, sync_playwright

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / 'android/test'))
from workbench_group_history import FIXTURE
from workbench_latest_anchor import enter, split_view

SPARSE = FIXTURE + """
window.khWorkbenchOwner = () => 'test-local-owner';
// The editor's recent pages are mostly tools. The reviewer has plenty of
// visible text and requests in the newest page.
for (const item of items.editor) {
    if ([435, 450, 460].includes(item.order)) item.type = 'userMessage';
    else if (item.order > 470 && ![820, 830].includes(item.order)) {
        item.type = 'commandExecution';
        item.command = '检查文件';
        item.text = '查看本机文件';
    }
}
for (const item of items.reviewer) if (item.order % 8 === 0) item.type = 'userMessage';
const localHistory = window.testRequest;
window.testRequest = async (method, path, body) => {
    const result = await localHistory(method, path, body);
    if (path.includes('/timeline?')) for (const entry of result.entries) {
        const item = items[entry.threadId][entry.order-1];
        if (item.type === 'userMessage') entry.kind = 'user';
        if (item.type === 'commandExecution') {
            entry.kind = 'activity';
            entry.item = item;
        }
    }
    return result;
};
"""


def select(page, kind, identifier):
    page.locator(f'.wb-rail [data-action="select-{kind}"][data-id="{identifier}"] .wb-row-title').first.click()


def ready(page):
    expect(page.locator('#wb-stage')).to_be_visible()
    page.evaluate("window.khWorkbenchOwner=()=>'test-local-owner'")


def at_bottom(reader):
    return reader.evaluate('e => e.scrollHeight - e.clientHeight - e.scrollTop <= 3')


def group_backfill(browser):
    page = browser.new_page(viewport={'width': 1290, 'height': 800})
    enter(page, 'desktop', SPARSE)
    ready(page)
    page.evaluate('window.delayHistory=true')
    select(page, 'group', 'journal')
    expect(page.locator('#wb-stream')).to_contain_text('editor 历史消息 830')
    page.wait_for_function('!!releaseHistory')
    split_view(page, 'desktop')
    editor = page.locator('.wb-split-col-stream[data-reader="editor"]')
    reviewer = page.locator('.wb-split-col-stream[data-reader="reviewer"]')
    expect(editor.get_by_text('editor 历史消息 830', exact=False)).to_be_in_viewport()
    expect(editor.locator('button[data-action="group-load-more"]')).to_be_hidden()
    page.evaluate('window.delayHistory=false; releaseHistory()')
    expect(editor).to_contain_text('editor 历史消息 435')
    assert page.evaluate('historyCalls') == [{'editor': 791}, {'editor': 631}, {'editor': 471}]
    assert at_bottom(editor)
    assert reviewer.locator('.wb-msg.is-user').count() >= 3
    select(page, 'thread', 'reviewer')
    select(page, 'group', 'journal')
    expect(editor).to_contain_text('editor 历史消息 435')
    assert page.evaluate('historyCalls.length') == 3
    print('PASS cold group split fills only the sparse member while the latest message stays visible, revisit reuses memory', flush=True)
    page.close()


def single_backfill(browser):
    page = browser.new_page(viewport={'width': 1100, 'height': 760})
    enter(page, 'desktop', SPARSE)
    ready(page)
    select(page, 'thread', 'editor')
    reader = page.locator('#wb-stream')
    expect(reader).to_contain_text('editor 历史消息 435')
    assert page.evaluate('threadHistoryCalls.map(x=>x.before)') == [711, 551]
    assert at_bottom(reader)
    print('PASS cold single thread reads multiple local pages and keeps the latest message visible', flush=True)
    page.close()


def silent_failure_then_retry(browser):
    page = browser.new_page(viewport={'width': 1100, 'height': 760})
    enter(page, 'desktop', SPARSE)
    ready(page)
    page.evaluate('window.failHistory = true')
    select(page, 'group', 'journal')
    reader = page.locator('#wb-stream')
    expect(reader).to_contain_text('editor 历史消息 830')
    page.wait_for_function('historyCalls.length === 1')
    more = reader.locator('[data-action="group-load-more"]')
    expect(more).to_be_enabled()
    expect(reader.get_by_text('网络暂时断开', exact=False)).to_have_count(0)
    more.click()
    expect(reader).to_contain_text('reviewer 历史消息 671')
    assert page.evaluate('historyCalls.length') == 2
    print('PASS a failed background read keeps the latest messages and leaves manual pagination usable', flush=True)
    page.close()


def bounded_backfill(browser):
    page = browser.new_page(viewport={'width': 1100, 'height': 760})
    enter(page, 'desktop', SPARSE + '''
      for (const item of items.editor) {
          item.type = 'commandExecution';
          item.command = '读取目录';
          item.text = '读取目录';
      }
    ''')
    ready(page)
    select(page, 'thread', 'editor')
    page.wait_for_function('threadHistoryCalls.length === 4')
    expect(page.locator('#wb-stream [data-action="load-more"]')).to_be_enabled()
    assert page.evaluate('threadHistoryCalls.map(x=>x.before)') == [711, 551, 391, 231]
    print('PASS tool-only history stops at the four-page automatic limit', flush=True)
    page.close()


def oversized_backfill(browser):
    page = browser.new_page(viewport={'width': 1100, 'height': 760})
    enter(page, 'desktop', SPARSE + """
      Object.assign(items.editor[550], {type:'agentMessage', text:'旧页中的超大记录', output:'x'.repeat(4_200_000)});
    """)
    ready(page)
    select(page, 'thread', 'editor')
    reader = page.locator('#wb-stream')
    page.wait_for_function('threadHistoryCalls.length === 1')
    expect(reader.locator('[data-action="load-more"]')).to_be_visible()
    expect(reader).to_contain_text('editor 历史消息 830')
    expect(reader).not_to_contain_text('旧页中的超大记录')
    assert page.evaluate('threadHistoryCalls.length') == 1
    print('PASS an oversized background page is left out of the active transcript', flush=True)
    page.close()


if __name__ == '__main__':
    with sync_playwright() as manager:
        browser = manager.chromium.launch(channel='msedge', headless=True)
        group_backfill(browser)
        single_backfill(browser)
        silent_failure_then_retry(browser)
        bounded_backfill(browser)
        oversized_backfill(browser)
