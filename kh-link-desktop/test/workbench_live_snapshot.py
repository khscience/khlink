"""A delayed connector read must not replay a previous turn over a newer event."""
from pathlib import Path
import os
import sys

from playwright.sync_api import expect, sync_playwright

ROOT=Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT/'android/test'))
from workbench_latest_anchor import enter, wait_until

RACE = """
threads[0].status = 'completed';
window.holds = new Map(); window.releaseReads = new Map(); window.seenRoutes = [];
window.hold = kind => holds.set(kind,true);
window.release = kind => { releaseReads.get(kind)(); releaseReads.delete(kind) };
window.indexOnly = () => { threads[0].status='running'; threads[0].updatedAt=Date.now();
  append('editor','agentMessage','新轮回复'); sendEvent({type:'threads.updated',threadId:'editor'}); };
window.indexStatus = status => {threads[0].status=status;threads[0].updatedAt=Date.now()};
window.setDelta = text => delta('editor', {text,itemId:'latest',reasoning:''});
const readBeforeDelay = window.testRequest;
window.testRequest=async(method,path,body)=>{
  if (path==='/workbench/command' && body.action.startsWith('followup.')) {
    window.queueCalls=(window.queueCalls||0)+1;
    return new Promise(resolve=>window.finishAction=()=>resolve({result:{accepted:true}}));
  }
  const data=await readBeforeDelay(method,path,body);
  if (window.queueFixture && path.includes('editor/items?')) data.followups=structuredClone(queueFixture);
  const kind = path==='/workbench/threads'?'index':path==='/workbench/bootstrap'?'bootstrap':
    path.includes('/timeline?')?'group':path.includes('editor/items?')&&!path.includes('limit=24')?'thread':'';
  if (kind) seenRoutes.push(kind);
  if (holds.delete(kind)) await new Promise(resolve=>releaseReads.set(kind,resolve));
  return data;
};
"""

def run(browser, scenario):
    page=browser.new_page(viewport={'width':1180,'height':800})
    enter(page,'desktop',RACE)
    rows=page.locator('.wb-rail')
    thread=rows.locator('[data-action=select-thread][data-id=editor]').first
    # Bind the fixture's account to the visible index before opening a conversation.
    page.evaluate("async()=>{window.user='test';window.khWorkbenchOwner=()=>user;await KhWorkbench.reloadIndex()}")
    if scenario in ('group','group-status'):
        rows.locator('[data-action=select-group][data-id=journal]').first.click()
    else:
        thread.click()
    reader=page.locator('#wb-stream')
    expect(reader).to_contain_text('请检查本次修改')
    page.wait_for_timeout(600)
    def pause(kind,trigger):
        page.evaluate("hold",kind)
        page.evaluate(trigger)
        wait_until(page,'kind=>releaseReads.has(kind)',kind)
    if scenario=='queue-account':
        page.evaluate("""async()=>{queueFixture=[{id:'id1',text:'甲的消息',state:'desktop_queued'}];
            await KhWorkbench.reloadIndex(); await KhWorkbench.refreshCurrent()}""")
        panel=page.locator('.wb-queue-panel')
        def expand():
            if not panel.evaluate('el=>el.open'):
                panel.locator('summary').click()
        expand()
        steer=panel.get_by_role('button',name='立即引导',exact=True)
        steer.click()
        wait_until(page,'window.queueCalls===1')
        expect(steer).to_be_disabled()
        page.evaluate("""async()=>{window.firstDone=finishAction;user='other';queueFixture[0].text='乙的消息';
          await KhWorkbench.reloadIndex()}""")
        thread.click()
        expect(panel).to_contain_text('乙的消息')
        expand()
        expect(steer).to_be_enabled(timeout=1500)
        steer.click()
        wait_until(page,'window.queueCalls===2')
        page.evaluate('firstDone()')
        page.wait_for_timeout(200)
        expect(steer).to_be_disabled()
        page.evaluate('finishAction()')
        expect(steer).to_be_enabled()
    elif scenario=='queue-window':
        page.evaluate("""async()=>{queueFixture=[{id:'held',text:'原消息',state:'pending',waitingForCodexWriter:true}];
          await KhWorkbench.refreshCurrent()}""")
        panel=page.locator('.wb-queue-panel')
        if not panel.evaluate('el=>el.open'):
            panel.locator('summary').click()
        window_button=panel.get_by_role('button',name='用原窗口发送')
        # The old panel can still receive a click before the new account's index arrives.
        page.evaluate("user='other'")
        window_button.click()
        expect(page.get_by_role('dialog')).to_have_count(0)
        assert not page.evaluate('window.queueCalls'), 'stale queue action after switching accounts'
        page.evaluate("user='test'")
        window_button.click()
        expect(page.get_by_role('dialog')).to_be_visible()
        page.evaluate("async()=>{queueFixture[0].state='uncertain';await KhWorkbench.refreshCurrent()}")
        page.get_by_role('dialog').get_by_role('button',name='用原窗口发送',exact=True).click()
        page.wait_for_timeout(150)
        assert page.evaluate("window.queueCalls||0")==0, 'confirmation steered an uncertain delivery'
        expect(window_button).to_have_count(0)
    elif scenario=='index-only':
        page.evaluate('indexOnly()')
        expect(thread).to_have_attribute('data-row-status','running')
        expect(reader).to_contain_text('新轮回复',timeout=3000)
    elif scenario in ('index','bootstrap'):
        pause(scenario,"()=>{sendEvent({type:'threads.updated'})}" if scenario=='index' else "()=>{void KhWorkbench.reloadIndex()}")
        page.evaluate("changeStatus('editor','running')")
        expect(thread).to_have_attribute('data-row-status','running')
        page.evaluate('release',scenario)
        page.wait_for_timeout(300)
        expect(thread).to_have_attribute('data-row-status','running',timeout=1000)
        page.evaluate("()=>{indexStatus('completed');sendEvent({type:'threads.updated'})}")
        expect(thread).not_to_have_attribute('data-row-status','running')
    elif scenario in ('reconnect','account','overlap'):
        pause('index',"()=>{sendEvent({type:'threads.updated'})}")
        if scenario=='reconnect':
            page.evaluate("()=>{indexStatus('running');sendEvent({type:'reconnected'})}")
        elif scenario=='account':
            page.evaluate("()=>{user='other';indexStatus('running');return KhWorkbench.reloadIndex()}")
        else:
            page.evaluate("()=>{indexStatus('running');return KhWorkbench.reloadIndex()}")
        expect(thread).to_have_attribute('data-row-status','running')
        page.evaluate("release('index')")
        page.wait_for_timeout(300)
        expect(thread).to_have_attribute('data-row-status','running',timeout=1000)
    elif scenario=='group-status':
        pause('group',"()=>{sendEvent({type:'items.updated',threadId:'editor',payload:{}})}")
        page.evaluate("changeStatus('editor','running')")
        stop=page.locator('[data-action=stop-member][data-thread-id=editor]').first
        expect(stop).to_be_visible()
        page.evaluate("()=>{hold('group');release('group')}")
        wait_until(page,'releaseReads.has("group")')
        expect(stop).to_be_visible(timeout=1000)
        page.evaluate("release('group')")
    elif scenario in ('thread','group'):
        pause(scenario,"()=>{sendEvent({type:'items.updated',threadId:'editor',payload:{}})}")
        page.evaluate("setDelta('新轮流式输出')")
        expect(reader).to_contain_text('新轮流式输出')
        page.evaluate('release',scenario)
        page.wait_for_timeout(250)
        expect(reader).to_contain_text('新轮流式输出',timeout=1000)
        pause(scenario,"()=>{sendEvent({type:'items.updated',threadId:'editor',payload:{}})}")
        page.evaluate("()=>{sendEvent({type:'item.delta',threadId:'editor',payload:{cleared:true}})}")
        page.evaluate('release',scenario)
        page.wait_for_timeout(250)
        expect(reader).not_to_contain_text('新轮流式输出')
    page.close()
    print('PASS',scenario,flush=True)

if __name__=='__main__':
    with sync_playwright() as p:
        exe=next((Path(os.environ['LOCALAPPDATA'])/'ms-playwright').glob('chromium_headless_shell-*/chrome-win/headless_shell.exe'),None)
        browser=p.chromium.launch(executable_path=str(exe)) if exe else p.chromium.launch(channel='msedge')
        for name in sys.argv[1:] or ('index','bootstrap','thread','group','group-status','index-only','reconnect','account','overlap','queue-account','queue-window'):
            run(browser,name)
        browser.close()

