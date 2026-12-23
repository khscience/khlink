"""Exercise reuse, moving page boundaries, owner isolation and large pages in the desktop reader."""
from pathlib import Path
import sys

from playwright.sync_api import expect, sync_playwright

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / 'android/test'))
from workbench_group_history import FIXTURE as BASE_HISTORY
from workbench_latest_anchor import enter

FIXTURE = BASE_HISTORY + """
for (const id of ids) for (const entry of items[id]) {
    if (entry.order % 8 === 0) entry.type = 'userMessage';
}
const regularHistory = window.testRequest;
window.testRequest = async (method, path, body) => {
    const result = await regularHistory(method, path, body);
    if (path.includes('/timeline?')) for (const entry of result.entries) {
        if (entry.order % 8 === 0) entry.kind = 'user';
    }
    return result;
};
"""


def open_chat(page, kind, chat_id):
    page.locator(f'.wb-rail [data-action=select-{kind}][data-id="{chat_id}"]').first.click()
    expect(page.locator('#wb-stream')).to_contain_text('历史消息 830')


def earlier(page, kind, text):
    action = 'group-load-more' if kind == 'group' else 'load-more'
    page.locator(f'#wb-stream [data-action={action}]').click()
    expect(page.locator('#wb-stream')).to_contain_text(text)


def moving_window(browser, kind):
    page = browser.new_page(viewport={'width': 1100, 'height': 780})
    enter(page, 'desktop', FIXTURE)
    page.evaluate("window.khWorkbenchOwner=()=>'电脑甲'")
    chat_id, first = ('journal', 671) if kind == 'group' else ('editor', 551)
    count = 'historyCalls.length' if kind == 'group' else 'threadHistoryCalls.length'
    for visit in range(3):
        open_chat(page, kind, chat_id)
        older = f'editor 历史消息 {first}'
        if visit == 0:
            earlier(page, kind, older)
        else:
            expect(page.locator('#wb-stream')).to_contain_text(older)
        assert page.evaluate(count) == 1
        if visit == 2:
            expect(page.locator('#wb-stream')).to_contain_text(f'editor 历史消息 {791 if kind == "group" else 711}')
            expect(page.locator('#wb-stream')).to_contain_text('新的实时回复')
        open_chat(page, 'thread', 'reviewer')
        if visit == 1:
            page.evaluate('appendHistoryLive()')
    page.close()
    print('PASS desktop', kind, 'reopen with identical and shifted cursors, no missing middle row or repeat GET', flush=True)


def changed_owner_and_size(browser):
    page = browser.new_page(viewport={'width': 1100, 'height': 780})
    enter(page, 'desktop', FIXTURE + """
        window.editOld=(text, large=false)=>{
            items.editor[550].text=text;
            if (large) items.editor[550].output='A'.repeat(1400000);
        };
    """)
    page.evaluate("window.owner='甲';window.khWorkbenchOwner=()=>owner")
    for index, (owner, expected) in enumerate([('甲', 'editor 历史消息 551'), ('', '重新读取的旧消息'), ('乙', '包含大附件的记录'), ('乙', '大页再次读取')]):
        if index:
            page.evaluate('([id,text,n])=>{owner=id;editOld(text,n===2)}', [owner, expected, index])
        open_chat(page, 'thread', 'editor')
        earlier(page, 'thread', expected)
        assert page.evaluate('threadHistoryCalls.length') == index + 1
        open_chat(page, 'thread', 'reviewer')
    page.close()
    print('PASS desktop logout and new owner cannot reuse previous pages, very large pages bypass RAM', flush=True)


def recovery_and_rebuild(browser):
    page = browser.new_page(viewport={'width': 1100, 'height': 780})
    enter(page, 'desktop', FIXTURE + """
        let official='',slow=false;
        window.setOfficial=text=>{official=text};
        window.setOldText=text=>{items.editor[550].text=text};
        const readDuringEvents=testRequest;
        window.testRequest=async(method,route,body)=>{
            if (route.includes('/editor/items?') && !route.includes('before=')) {
                if (route.includes('sync=1') && official) { append('editor','agentMessage',official); official=''; }
                if (slow) await new Promise(resolve=>setTimeout(resolve,180));
            }
            return readDuringEvents(method,route,body);
        };
        window.burst=()=>{
            slow=true;
            append('editor','agentMessage','持续写入时的新消息');
            window.moreEvents=setInterval(()=>sendEvent({type:'items.updated',threadId:'editor',payload:{count:1}}),30);
        };
        window.stopBurst=()=>{slow=false;clearInterval(moreEvents)};
    """)
    page.evaluate("window.khWorkbenchOwner=()=>'甲'")
    open_chat(page, 'thread', 'editor')
    earlier(page, 'thread', 'editor 历史消息 551')
    page.evaluate("""()=>{ setOldText('修订过的历史正文'); sendEvent({type:'history.updated',threadId:'editor',payload:{fullHistory:true}}); }""")
    expect(page.locator('#wb-stream')).not_to_contain_text('editor 历史消息 551')
    earlier(page, 'thread', '修订过的历史正文')
    assert page.evaluate('threadHistoryCalls.length') == 2
    page.evaluate("()=>{ setOfficial('重连后已同步本轮'); sendEvent({type:'reconnected',seq:59}); }")
    expect(page.locator('#wb-stream')).to_contain_text('重连后已同步本轮')
    page.evaluate("()=>{setOfficial('回到工作台后的回复');dispatchEvent(new Event('focus'))}")
    expect(page.locator('#wb-stream')).to_contain_text('回到工作台后的回复')
    page.evaluate('burst()')
    expect(page.locator('#wb-stream')).to_contain_text('持续写入时的新消息', timeout=2500)
    page.evaluate('stopBurst()')
    page.close()
    print('PASS history rebuild revokes an open page, reconnect/focus sync and sustained events cannot starve the reader', flush=True)


if __name__ == '__main__':
    with sync_playwright() as manager:
        browser = manager.chromium.launch(channel='msedge', args=['--disable-gpu'])
        for kind in ('thread', 'group'):
            moving_window(browser, kind)
        changed_owner_and_size(browser)
        recovery_and_rebuild(browser)
        browser.close()
