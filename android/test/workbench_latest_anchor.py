"""Bottom execution preview, jump-to-latest, and independent group/member scrolling."""
from time import monotonic

from playwright.sync_api import expect, sync_playwright

from workbench_ai_group import DESKTOP, MOBILE
from workbench_list_search import ORIGIN, ROOT, serve


FIXTURE = """
const ids=['editor','reviewer'];
const threads=ids.map((id,i)=>({id,title:['编辑文案','核对配图'][i],
  backend:i?'claude':'codex',status:i?'idle':'running',updatedAt:Date.now()}));
const members=threads.map((t,i)=>({threadId:t.id,backend:t.backend,role:i?'配图':'编辑'}));
const group={id:'journal',name:'编辑组',mode:'free',members};
const items={}, streams={}, questions={};
let serial=0, pendingPoll, seq=0;
function append(id,type,text) {
  const n=++serial;
  items[id].push({id:id+n,type,text,createdAt:n,order:n});
}
for (const id of ids) {
  items[id]=[];
  for (let i=0;i<34;i++) append(id,'agentMessage','此前回复 '+i+'。请核对图片和对应的说明文字。');
  append(id,'userMessage','请检查本次修改。');
}
window.sendEvent=(evt)=>{
  if (window.desktopEvent) { desktopEvent({payload:evt}); return; }
  const resolve=pendingPoll; pendingPoll=null;
  resolve({events:[{...evt, seq:++seq}],seq});
};
window.pollReady=()=>!!(pendingPoll||window.desktopEvent);
window.changeStatus=(id,status)=>{
  threads.find(t=>t.id===id).status=status;
  if (status==='completed') streams[id]=null;
  sendEvent({type:'thread.status',threadId:id,payload:{status}});
};
window.delta=(id,stream)=>{
  streams[id]={...stream,updatedAt:Date.now()};
  sendEvent({type:'item.delta',threadId:id,payload:streams[id]});
};
window.ask=()=>{questions.editor={requestId:'q-1',question:'选哪张图？',options:['海边','山顶']}};
window.startGroupTurn=()=>{
  questions.editor=null;
  threads[0].status='running';
  streams.editor={text:'汇总本轮改动'};
};
window.replyToGroup=()=>append('reviewer','agentMessage','新配图可用了');
window.testRequest=async(method,route)=>{
  if (route.includes('/events?')) return new Promise(resolve=>{pendingPoll=resolve});
  if (route==='/workbench/bootstrap') return structuredClone({threads,groups:[group],seq});
  if (route==='/workbench/groups') return {groups:[group]};
  if (route==='/workbench/threads') return structuredClone({threads});
  if (route.includes('/timeline?')) {
    const states=members.map((m,i)=>({...m,status:threads[i].status,stream:streams[m.threadId]}));
    if (states.find(m=>m.threadId==='reviewer')?.status==='completed') {
      // The bridge resolves on a microtask and the reader restores its position on the next frame.
      setTimeout(()=>requestAnimationFrame(()=>requestAnimationFrame(()=>{document.documentElement.dataset.fixtureCompleted='ready'})),0);
    }
    const entries=members.flatMap(m=>items[m.threadId].map(v=>({...m,id:v.id,at:v.createdAt,
      order:v.order,text:v.text,kind:v.type==='userMessage'?'user':'agent'}))).sort((a,b)=>a.at-b.at);
    return structuredClone({group,members:states,entries,limitPerMember:40});
  }
  if (route.includes('/items?')) {
    const id=route.split('/')[3];
    return structuredClone({items:items[id],stream:streams[id],question:questions[id]});
  }
  return {};
};
"""

DESKTOP_EVENTS = """
const subscribers=new Set();
__TAURI__.event.listen=async(name,callback)=>{
  if (name==='workbench-event') {
    subscribers.add(callback);
    window.desktopEvent=event=>subscribers.forEach(notify=>notify(event));
  }
  return ()=>subscribers.delete(callback);
};
"""


TOOLS = """
threads.push({id:'producer',title:'发布',backend:'codex',updatedAt:Date.now()});
members.push({threadId:'producer',role:'发布',backend:'codex'});
items.producer=[];
append('producer','userMessage','检查封面');
for (const thread of threads) thread.status='running';
append('editor','userMessage','请找一下修改记录。');
const tools={editor:['commandExecution','读取目录清单'],reviewer:['fileChange','旧配图草案'],producer:['fileChange','整理发布说明']};
window.setToolReasoning=(id,text)=>{
  tools[id]=['reasoning',text];
  sendEvent({type:'items.updated',threadId:id,payload:{updatedAt:Date.now()}});
};
window.toolCalls=[];
let heldTool;
window.releaseTool=()=>{heldTool(); heldTool=null};
const ordinaryRequest=window.testRequest;
window.testRequest=async(method,path,body)=>{
  if (!path.includes('/items?limit=24')) return ordinaryRequest(method,path,body);
  const id=path.split('/')[3];
  toolCalls.push(id);
  const [type,text]=tools[id];
  const detail={items:[...items[id],{id:'latest-'+id,type,text,order:serial+1,createdAt:Date.now()}]};
  if (id==='reviewer' && !streams.reviewer) {
    return new Promise(resolve=>{heldTool=()=>resolve(detail)});
  }
  return detail;
};
"""


def enter(page, skin, extra=''):
    if skin=='desktop':
        page.add_init_script(FIXTURE+extra+DESKTOP+DESKTOP_EVENTS)
        page.goto((ROOT/'kh-link-desktop/src/index.html').as_uri())
        page.evaluate("KhProfiles.navigate('workbench')")
    else:
        page.route(ORIGIN+'**',serve)
        page.add_init_script(FIXTURE+extra+MOBILE)
        page.goto(ORIGIN+'mobile.html')
        page.evaluate("id=>applyWorkbenchTheme({id,tokens:{}})",skin)
    page.evaluate("KhWorkbench.reloadIndex()")


def split_view(page, skin):
    page.locator('[data-action=group-mode][data-mode=split]:visible').first.click()


def wait_until(page, predicate, arg=None):
    # The WebView CSP blocks eval in deferred callbacks used by Playwright's page-side poller.
    deadline=monotonic()+15
    while not page.evaluate(predicate,arg):
        if monotonic()>=deadline:
            raise AssertionError('Timed out waiting for '+predicate)
        page.wait_for_timeout(50)


def verify(page, skin):
    mobile = skin != 'desktop'
    enter(page,skin)
    def event(js):
        wait_until(page,'()=>pollReady()')
        page.evaluate(js)
    def bottom(selector):
        wait_until(page,"""s=>{const e=document.querySelector(s);
            return e && e.scrollHeight>e.clientHeight+100 && e.scrollHeight-e.clientHeight-e.scrollTop<3}""",arg=selector)
    def history(selector, distance=None):
        pane=page.locator(selector)
        pane.evaluate("""async (e,distance)=>{
            e.scrollTop=distance===null ? 40 : e.scrollHeight-e.clientHeight-distance;
            await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
        }""",distance)
        return pane.evaluate('e=>e.scrollTop')
    def assert_floating(anchor):
        expect(anchor).to_be_visible()
        button=anchor.bounding_box()
        window=anchor.locator('xpath=ancestor::section[contains(@class,"wb-member-window")]')
        composer=(window.locator('.wb-pane-input') if window.count() else page.locator('#wb-composer-input')).bounding_box()
        assert button['y']+button['height'] <= composer['y']+2, (skin,button,composer)
        assert anchor.evaluate("""e=>{const r=e.getBoundingClientRect();
            return e.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2))}""")

    rail=page.locator('.wb-rail')
    rail.locator('[data-action=select-thread][data-id=editor]').first.click()
    stream='#wb-stream'
    anchor=page.locator('#wb-body-slot .wb-latest-anchor')
    bottom(stream)
    expect(anchor).to_contain_text('正在思考')
    assert_floating(anchor)
    event("delta('editor',{reasoning:'检查本次图例'})")
    expect(anchor.locator('.wb-latest-preview')).to_have_text('思考 · 检查本次图例')
    offset=history(stream,80)
    event("delta('editor',{text:'按日期排序完成，正在复核标题。'})")
    expect(anchor).to_contain_text('按日期排序')
    after=page.locator(stream).evaluate('e=>e.scrollTop')
    assert abs(after-offset)<2, (skin,'reading position after stream update',offset,after)
    event("changeStatus('editor','completed')")
    expect(anchor).to_have_attribute('data-mode','latest')
    anchor.click()
    bottom(stream)
    expect(anchor).to_be_hidden()
    history(stream,80)
    expect(anchor).to_have_attribute('data-mode','latest')
    expect(anchor).to_be_visible()
    page.evaluate('async()=>{ask();await KhWorkbench.refreshCurrent()}')
    expect(anchor).to_have_attribute('data-mode','question')
    anchor.click()
    expect(page.locator('#wb-t-tray [data-q-card] button').first).to_be_focused()

    if mobile:
        page.evaluate('mobileBack()')
    page.evaluate('startGroupTurn()')
    rail.locator('[data-action=select-group][data-id=journal]').first.click()
    bottom(stream)
    expect(anchor).to_contain_text('汇总本轮改动')
    assert_floating(anchor)
    event("changeStatus('reviewer','running')")
    event("delta('reviewer',{text:'正在对照封面'})")
    expect(anchor).to_contain_text('2 位运行')
    expect(anchor).to_contain_text('配图')
    expect(anchor).to_contain_text('正在对照封面')
    event("changeStatus('reviewer','completed')")
    expect(page.locator('html')).to_have_attribute('data-fixture-completed','ready')
    expect(anchor).to_contain_text('汇总本轮改动')
    position=history(stream)
    assert abs(position-40)<2, (skin,position)
    page.evaluate("async()=>{replyToGroup();await KhWorkbench.refreshCurrent()}")
    unread=page.locator('#m-new-reply')
    expect(unread).to_contain_text('配图')
    expect(anchor).to_be_hidden()
    after=page.locator(stream).evaluate('e=>e.scrollTop')
    assert abs(after-position)<2, (skin,'reading position after completed reply',position,after)
    unread.click()
    bottom(stream)
    expect(unread).to_be_hidden()
    expect(anchor).to_be_visible()
    split_view(page,skin)
    cols=page.locator('.wb-split-col')
    running=cols.nth(0).locator('.wb-latest-anchor')
    idle=cols.nth(1).locator('.wb-latest-anchor')
    first='.wb-split-col-stream[data-reader=editor]'
    second='.wb-split-col-stream[data-reader=reviewer]'
    bottom(first)
    expect(running).to_contain_text('汇总本轮改动')
    if mobile:
        page.evaluate("KhMobileWorkbench.goToMember('reviewer')")
    bottom(second)
    expect(idle).to_be_hidden()
    history(second)
    expect(idle).to_have_attribute('data-mode','latest')
    assert_floating(idle)
    idle.click()
    bottom(second)
    expect(idle).to_be_hidden()
    if mobile:
        event("delta('editor',{text:'第三版已经写好'})")
        expect(unread).to_contain_text('编辑')
        unread.click()
        wait_until(page,"()=>document.querySelector('.wb-split-grid').scrollLeft<1")
        expect(running).to_contain_text('第三版已经写好')
    event("changeStatus('editor','completed')")
    expect(running).to_be_hidden()
    print('PASS',skin,'live and idle anchors, scroll preservation, questions and member routing',flush=True)


def verify_tool_preview(page, skin):
    enter(page,skin,TOOLS)
    page.locator('.wb-rail [data-action=select-group][data-id=journal]').first.click()
    merged=page.locator('#wb-body-slot .wb-latest-anchor')
    expect(merged).to_contain_text('命令 · 读取目录清单')
    assert page.evaluate('toolCalls')==['editor']
    split_view(page,skin)
    cols=page.locator('.wb-split-col')
    expect(cols.first.locator('.wb-latest-anchor')).to_contain_text('读取目录清单')
    if skin!='desktop':
        assert page.evaluate('new Set(toolCalls).size')==1
        page.evaluate("KhMobileWorkbench.goToMember('reviewer')")
    wait_until(page,"()=>toolCalls.includes('reviewer')")
    if skin=='desktop':
        wait_until(page,"()=>toolCalls.includes('producer')")
    else:
        assert not page.evaluate("toolCalls.includes('producer')")
    wait_until(page,'()=>pollReady()')
    page.evaluate("delta('reviewer',{text:'配图已换成终稿'})")
    expect(cols.nth(1).locator('.wb-latest-anchor')).to_contain_text('配图已换成终稿')
    def select_member(id):
        if skin=='desktop':
            page.locator('.wb-team-switch').click()
            page.locator(f'.wb-topo-node[data-id="{id}"]').click()
            expect(page.locator(f'.wb-member-window[data-source-thread="{id}"] .wb-pane-input')).to_be_focused()
        else:
            page.evaluate("id=>KhMobileWorkbench.goToMember(id)",id)
    select_member('producer')
    target=page.locator('.wb-split-col').filter(has=page.locator('[data-reader=producer]')).locator('.wb-latest-anchor')
    expect(target).to_contain_text('变更 · 整理发布说明')
    for reasoning, expected in [('[]','正在思考'),('检查发布日期','思考 · 检查发布日期')]:
        wait_until(page,'()=>pollReady()')
        page.evaluate("text=>setToolReasoning('producer',text)",reasoning)
        expect(target.locator('.wb-latest-preview')).to_have_text(expected,timeout=10000)
    page.evaluate('releaseTool()')
    select_member('reviewer')
    expect(cols.nth(1).locator('.wb-latest-anchor')).to_contain_text('配图已换成终稿')
    print('PASS',skin,'tool-only previews, on-screen fetches and late responses',flush=True)


if __name__=='__main__':
    with sync_playwright() as manager:
        browser=manager.chromium.launch(channel='msedge',args=['--disable-gpu'])
        for skin in ('minimal','codex','wechat','desktop'):
            mobile=skin!='desktop'
            for test in (verify,verify_tool_preview):
                page=browser.new_page(viewport={'width':360 if mobile else 1280,'height':750},
                                      is_mobile=mobile,has_touch=mobile,reduced_motion='reduce')
                test(page,skin)
                page.close()
        browser.close()
