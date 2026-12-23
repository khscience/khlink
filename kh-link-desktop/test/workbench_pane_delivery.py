"""Real desktop DOM events with independently delayed member and attachment receipts."""
import base64
import os
import sys
from pathlib import Path

from playwright.sync_api import expect, sync_playwright

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / 'android/test'))
from workbench_latest_anchor import enter, split_view, wait_until

FIXTURE = """
const baseRequest = window.testRequest;
window.requests = []; window.commands = [];
const queue = new Map();
let failEditor = true;
group.mode = 'teamwork';
window.testRequest = async (method,path,body) => {
  if (path.endsWith('/attachments')) {
    await new Promise(resolve=>window.releaseUpload=resolve);
    return {path:'C:/test/picture.png',name:body.name,mimeType:'image/png',kind:'image'};
  }
  if (path.endsWith('/send')) {
    requests.push(body);
    const id=body.targetThreadIds[0];
    if (id==='editor' && failEditor) {
      await new Promise(resolve=>window.releaseEditor=resolve);
      failEditor=false;
      return {results:[{ok:false,threadId:id,error:'离线',delivery:'not_sent'}]};
    }
    const item={id:'q-'+id,requestId:'q-'+id,text:body.text,state:'pending',origin:'workbench'};
    queue.set(id,[item]);
    return {results:[{ok:true,threadId:id,requestId:item.requestId,result:{queued:true,item}}]};
  }
  if (path==='/workbench/command') {
    commands.push(body);
    if (body.action==='followup.cancel') {queue.delete(body.threadId);return {result:{cancelled:true}};}
    return {result:{accepted:true}};
  }
  const result=await baseRequest(method,path,body);
  if (path.includes('/timeline?')) for (const m of result.members) {
    m.followups=queue.get(m.threadId)||[];
    if (m.threadId==='reviewer') m.approvals=[{rpcId:'permit',request:{summary:'回归测试权限'}}];
  }
  if(path==='/workbench/bootstrap' || path==='/workbench/groups') result.storageScope='pane-test';
  return result;
};
"""


with sync_playwright() as manager:
    shells = (Path(os.environ.get('LOCALAPPDATA', '')) / 'ms-playwright').glob('chromium_headless_shell-*/chrome-win/headless_shell.exe')
    shell = next(shells, None)
    browser = manager.chromium.launch(executable_path=str(shell) if shell else None, args=['--disable-gpu'])
    page = browser.new_page(viewport={'width': 1440, 'height': 940}, reduced_motion='reduce')
    errors = []
    page.on('pageerror', lambda err: errors.append(str(err)))
    enter(page, 'desktop', FIXTURE)
    page.locator('.wb-rail [data-action=select-group][data-id=journal]').first.click()
    split_view(page,'desktop')
    editor = page.locator('.wb-member-window[data-source-thread=editor]')
    reviewer = page.locator('.wb-member-window[data-source-thread=reviewer]')
    a = editor.locator('.wb-pane-input')
    b = reviewer.locator('.wb-pane-input')
    expect(editor.locator('.wb-pulse-dot.running')).to_have_count(1)
    expect(reviewer.locator('.wb-pulse-dot.running')).to_have_count(0)
    expect(editor.locator('[data-action=send-pane]')).to_be_disabled()
    expect(reviewer.locator('.wb-pane-tray')).to_contain_text('回归测试权限')
    expect(editor.locator('.wb-pane-tray [data-action=approval-decide]')).to_have_count(0)
    reviewer.locator('[data-action=approval-decide][data-decision=accept]').click()
    wait_until(page,"()=>commands.some(c=>c.threadId==='reviewer' && c.args.rpcId==='permit')")

    a.fill('检查图片')
    b.fill('撰写说明')
    b.evaluate("e=>e.dispatchEvent(new KeyboardEvent('keydown',{bubbles:true,key:'Enter',isComposing:true}))")
    assert not page.evaluate('requests.length')
    data = base64.b64decode('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZ0AAAAASUVORK5CYII=')
    editor.locator('[data-pane-file]').set_input_files({'name':'picture.png','mimeType':'image/png','buffer':data})
    expect(editor.locator('[data-pane-chips] img')).to_have_count(1)
    expect(reviewer.locator('[data-pane-chips] img')).to_have_count(0)
    a.press('Enter')
    expect(a).to_have_value('')
    expect(editor.locator('.wb-outgoing')).to_contain_text('检查图片')
    expect(b).to_have_value('撰写说明')
    b.press('Enter')
    expect(reviewer.locator('.wb-pane-queue')).to_contain_text('撰写说明')
    expect(reviewer.locator('.wb-outgoing')).to_have_count(0)
    assert page.evaluate("requests.length===1 && requests[0].targetThreadIds.join()==='reviewer' && !requests[0].attachments.length")
    page.evaluate("releaseUpload()")
    wait_until(page, "()=>!!window.releaseEditor")
    assert page.evaluate("requests[1].targetThreadIds.join()==='editor' && requests[1].attachments[0].mimeType==='image/png'")
    b.fill('另一份草稿')
    page.evaluate("releaseEditor()")
    editor.locator('[data-action=restore-outgoing]').click()
    expect(a).to_have_value('检查图片')
    expect(editor.locator('[data-pane-chips] img')).to_have_count(1)
    expect(b).to_have_value('另一份草稿')
    a.press('Enter')
    expect(editor.locator('.wb-pane-queue')).to_contain_text('检查图片')
    expect(reviewer.locator('.wb-pane-queue')).to_contain_text('撰写说明')
    reviewer.locator('.wb-queue-panel summary').click()
    reviewer.locator('[data-action=queue-cancel]').click()
    page.get_by_role('button', name='取消这条消息', exact=True).click()
    expect(reviewer.locator('.wb-queue-panel')).to_have_count(0)
    expect(editor.locator('.wb-queue-panel')).to_have_count(1)
    assert page.evaluate("requests.length===3 && commands.filter(c=>c.action==='followup.cancel').every(c=>c.threadId==='reviewer')")
    # Only the status event may update this lamp; hold the scheduled timeline
    # refresh so it cannot accidentally mask a stale window header.
    page.evaluate("""() => {
        const prior = window.testRequest;
        window.testRequest = (method, route, body) => route.includes('/timeline?')
          ? new Promise(()=>{}) : prior(method,route,body);
        changeStatus('editor','completed');
    }""")
    expect(editor.locator('.wb-pulse-dot.running')).to_have_count(0)
    expect(editor.locator('.wb-pane-stop button')).to_have_count(0)
    page.evaluate("changeStatus('reviewer','running')")
    expect(reviewer.locator('.wb-pulse-dot.running')).to_have_count(1)
    expect(reviewer.locator('.wb-pane-stop button')).to_have_count(1)
    assert reviewer.locator('.wb-pulse-dot.running').evaluate("e=>getComputedStyle(e).backgroundColor") == 'rgb(245, 158, 11)'
    assert not errors, errors
    browser.close()
print('PASS member draft isolation, IME, delayed image, concurrent dispatch, failure recovery, queues and approval routing')
