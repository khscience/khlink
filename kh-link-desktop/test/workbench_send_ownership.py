"""Exercise real single/group/new task views across owner changes with synthetic bridge replies."""
import os
from pathlib import Path
import sys

from playwright.sync_api import expect, sync_playwright

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / 'android/test'))
from workbench_latest_anchor import enter, wait_until


MOCK = """
threads[0].status = 'idle';
window.user = 'A';
window.calls = [];
window.delayed = [];
const original = testRequest;
window.testRequest = async (method, route, body) => {
  if (route === '/workbench/attachments') {
    await new Promise(resolve => window.finishUpload = resolve);
    return {name:body.name, path:'A/test.txt', size:3, mimeType:'text/plain'};
  }
  if (route === '/workbench/command' || route.endsWith('/send')) {
    calls.push({user, route, body});
    if (window.hold) return new Promise(resolve => delayed.push(resolve));
    if (window.rejectTurn) return {ok:false, delivery:'uncertain', error:'等待同步'};
    if (route.endsWith('/send')) return {results:[{threadId:'editor',ok:true,requestId:'sent'}]};
    return {result:{accepted:true}};
  }
  const result = await original(method, route, body);
  if (route === '/workbench/bootstrap') result.storageScope = window.computer || user;
  return result;
};
window.echo = async (id, legacyFirst = false) => {
  if (legacyFirst) append('editor','userMessage','相同文字');
  append('editor','userMessage','相同文字');
  const item = items.editor.at(-1);
  if (id === 'other') item.requestId = 'other';
  else if (id !== null) item.raw = {requestId:calls[id].body.args.requestId};
  await KhWorkbench.refreshCurrent();
};
"""


def check(browser, skin, scenario):
    page = browser.new_page(viewport=dict(width=1180 if skin == 'desktop' else 405, height=820))
    page.set_default_timeout(4000)
    errors = []
    page.on('pageerror', lambda err: errors.append(str(err)))
    try:
        enter(page, skin, MOCK)
        page.evaluate("""async () => {
          if (window.KhAndroid) KhAndroid.workbenchScope=()=>user;
          else window.khWorkbenchOwner=()=>user;
          await KhWorkbench.reloadIndex();
        }""")
        if scenario == 'startup':
            page.evaluate("async()=>{window.computer='A'; user=''; await KhWorkbench.reloadIndex()}")
        group = scenario in ('group', 'draft')
        new = scenario in ('new', 'late-new')
        row = ('[data-action=select-group][data-id=journal]' if group else
               '[data-action=select-thread][data-id=editor]')
        def select():
            page.locator('.wb-rail ' + row).first.click()
            expect(page.locator('#wb-stream')).to_contain_text('请检查本次修改')

        if new:
            if skin == 'desktop':
                page.locator('[data-action=open-new-task]').first.click()
            else:
                page.evaluate("KhMobileWorkbench.openListAction('open-new-task')")
        else:
            select()
        prompt = page.locator('#wb-nt-prompt' if new else '#wb-composer-input')
        send = page.locator('#wb-form-new-task [type=submit]' if new else
                            '[data-action=send-group]:visible' if group else '[data-action=send-message]:visible').first
        status = page.locator('#wb-stream .wb-outgoing-status')
        def change(name):
            page.evaluate("async name=>{user=name;await KhWorkbench.reloadIndex()}", name)
        def submit():
            prompt.fill('相同文字')
            send.click()

        if scenario in ('single', 'group', 'new', 'return', 'computer', 'stay', 'startup'):
            prompt.evaluate("""el=>{
              const data = new DataTransfer();
              data.items.add(new File(['abc'],'test.txt',{type:'text/plain'}));
              el.dispatchEvent(new ClipboardEvent('paste',{bubbles:true,cancelable:true,clipboardData:data}));
            }""")
            wait_until(page, '()=>!!window.finishUpload')
            submit()
            if scenario == 'computer':
                page.evaluate("async()=>{window.computer='pc2'; await KhWorkbench.reloadIndex()}")
            elif scenario in ('stay', 'startup'):
                if scenario == 'startup':
                    change('A')
                else:
                    page.evaluate("KhWorkbench.reloadIndex()")
                page.evaluate("finishUpload()")
                expect(status).to_have_text('已提交')
                assert page.evaluate("calls.length===1 && calls[0].body.args.attachments[0].path==='A/test.txt'")
                assert not errors, errors
                print('PASS', skin, scenario, flush=True)
                return
            else:
                change('B')
            if scenario == 'return':
                change('A')
            page.evaluate('finishUpload()')
            page.wait_for_timeout(200)
            assert not page.evaluate('calls.length'), 'old attachment sent on owner change'
            expect(page.locator('#wb-form-new-task')).to_have_count(0)
        elif scenario == 'draft':
            # Account has changed in the host, but the old WebView is still visible.
            page.evaluate("user='B'")
            prompt.fill('旧页面的原稿')
            send.click()
            page.evaluate('KhWorkbench.reloadIndex()')
            select()
            expect(prompt).to_have_value('', timeout=900)
            assert not page.evaluate('calls.length'), 'old view submitted a group task'
        elif scenario == 'late-new':
            page.evaluate('window.hold=true')
            submit()
            wait_until(page, '()=>delayed.length===1')
            change('B')
            page.evaluate("delayed[0]({result:{threadId:'old-private-thread'}})")
            page.wait_for_timeout(200)
            expect(page.locator('#wb-form-new-task')).to_have_count(0)
            expect(page.locator('[data-id=old-private-thread]')).to_have_count(0)
            expect(page.locator('#wb-stream .wb-outgoing')).to_have_count(0)
        elif scenario == 'priority':
            submit()
            expect(status).to_have_text('已提交')
            submit()
            expect(status).to_have_count(2)
            page.evaluate("echo(0, true)")
            expect(status).to_have_count(0)
        elif scenario == 'lock':
            page.evaluate('window.hold=true')
            submit()
            wait_until(page, '()=>delayed.length===1')
            change('B')
            select()
            submit()
            wait_until(page, '()=>delayed.length===2')
            prompt.fill('下一条')
            expect(send).to_be_disabled()
            page.evaluate('delayed[0]({result:{accepted:true}})')
            page.wait_for_timeout(300)
            expect(send).to_be_disabled(timeout=600)
            page.evaluate('delayed[1]({result:{accepted:true}})')
            expect(send).to_be_enabled()
        elif scenario == 'uncertain':
            page.evaluate('window.rejectTurn=true')
            submit()
            expect(status).to_have_text('发送未确认', timeout=1500)
        elif scenario == 'echo':
            submit()
            expect(status).to_have_text('已提交')
            page.evaluate("echo('other')")
            expect(status).to_have_text('已提交', timeout=900)
            page.evaluate('echo(0)')
            expect(status).to_have_count(0)
            submit()
            expect(status).to_have_text('已提交')
            page.evaluate('echo(null)')
            expect(status).to_have_count(0)
        else:
            raise AssertionError(scenario)
        assert not errors, errors
        print('PASS', skin, scenario, flush=True)
    finally:
        page.close()


if __name__ == '__main__':
    with sync_playwright() as p:
        exe = next((Path(os.environ['LOCALAPPDATA'])/'ms-playwright').glob('chromium_headless_shell-*/chrome-win/headless_shell.exe'), None) if os.name == 'nt' else None
        browser = p.chromium.launch(executable_path=str(exe)) if exe else p.chromium.launch()
        failures = []
        for skin in ('desktop', 'minimal', 'codex', 'wechat'):
            for name in sys.argv[1:] or ('echo', 'priority', 'single', 'group', 'new', 'late-new',
                                        'return', 'computer', 'stay', 'startup', 'draft', 'lock', 'uncertain'):
                if name == 'startup' and skin != 'desktop':
                    continue
                try:
                    check(browser, skin, name)
                except Exception as err:
                    failures.append((skin, name))
                    print('FAIL', skin, name, str(err)[:350], flush=True)
        browser.close()
        assert not failures, failures
