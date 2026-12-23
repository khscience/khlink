"""Regression for member paging, routing, drafts and unread replies in the Android workbench."""
from pathlib import Path
from playwright.sync_api import sync_playwright, expect

ROOT = Path(__file__).resolve().parents[2]
ORIGIN = "https://workbench.khlink.invalid/"
ASSETS = [ROOT / "android/app/src/main/assets/workbench", ROOT / "kh-link-desktop/src"]
FIXTURE = """
const members = ['存储','命令行','测试'].map((role,i) => ({
  role, threadId: 't'+i, backend:'codex', title:role, status:'idle'
}));
const group = {id:'g',name:'验收群',mode:'teamwork',members};
const groups = [group, ...['free','supervisor','pipeline','parallel'].map(mode =>
  ({...group,id:mode,mode,name:mode,supervisorId:members[0].threadId}))];
window.offerTestDispatch = () => {groups.find(g=>g.id==='free').pendingRelays=[{type:'dispatch',id:'plan',fromRole:'主管',fromThreadId:'t2',fromBackend:'codex',
  items:[{role:'存储',toThreadId:'t0',text:'核对存储'},{role:'命令行',toThreadId:'t1',text:'检查命令行'}]}]};
window.removeFixtureGroup = id => {const n=groups.findIndex(g=>g.id===id); if(n>=0) groups.splice(n,1)};
window.setConflicts = conflicts => {group.conflicts = conflicts};
window.entries = [];
window.sent = [];
window.setMemberStatus = (index,status) => {members[index].status=status};
window.reply = i => {
  const n=entries.length;
  entries.push({kind:'agent',id:'r'+n,at:n+1,order:n,threadId:'t'+i,role:members[i].role,
    backend:'codex',text:members[i].role+'的第'+n+'条回复'});
};
entries.push({kind:'user',id:'u',at:1,order:0,threadId:'t0',role:'存储',backend:'codex',text:'开始检查'});
for(let n=0;n<60;n++) reply(n%3);
window.KhAndroid = {
 workbenchScope: () => 'qa-' + (sessionStorage.qaUser || 'one'),
 peekRead: route => sessionStorage.getItem('qa-cache:' + route),
 send(id, method, route, raw) {
  let value={};
  if(route.includes('/events?')) {
    window.eventPollCount=(window.eventPollCount||0)+1;
    window.finishEventPoll=(ok,value)=>acceptWorkbench(id,ok,ok?JSON.stringify({value}):'测试断线');
    return;
  }
  if(route==='/workbench/groups') value={groups};
  if(route==='/workbench/bootstrap' && window.failBootstrap) {
    queueMicrotask(()=>acceptWorkbench(id,false,'模拟连接中断')); return;
  }
  if(route==='/workbench/bootstrap') {window.bootstrapCount=(window.bootstrapCount||0)+1; value={groups,threads:[],seq:1};}
  const opened=groups.find(g=>route.split('/')[3]===g.id);
  if(route.includes('/timeline?')) value={group:opened,members,entries};
  if(opened && method==='POST' && route.endsWith('/relays/plan')) {
    opened.pendingRelays=[];
    value={ok:true,results:[{threadId:'t0',ok:true},{threadId:'t1',ok:false,role:'命令行',error:'测试未送达'}]};
  }
  if(opened && method==='PATCH'){
    const patch=JSON.parse(raw);
    if(patch.relays) patch.relays=patch.relays.map((r,i)=>({...r,id:r.id||'rule'+i}));
    value=Object.assign(opened,patch);
  }
  if(route==='/workbench/command' && JSON.parse(raw).action==='turn.stop'){
    (window.stopped??=[]).push(JSON.parse(raw).args.threadId);
    value={ok:true,result:{}};
  }
  if(route.endsWith('/send')) {
    const request=JSON.parse(raw); sent.push(request);
    value = window.nextResult || {results:request.targetThreadIds.map(threadId=>({ok:true,threadId,requestId:'mobile-'+threadId}))};
    window.nextResult=null;
  }
  const payload=JSON.stringify({value});
  if(route.endsWith('/bootstrap') || route.includes('/timeline?')) sessionStorage.setItem('qa-cache:' + route,payload);
  if(sessionStorage.hold && (route.endsWith('/bootstrap') || route.includes('/timeline?'))) {
    (window.held ??= []).push(()=>acceptWorkbench(id,true,payload)); return;
  }
  queueMicrotask(()=>acceptWorkbench(id,true,payload));
}};
"""

def serve(route):
    path = route.request.url.removeprefix(ORIGIN)
    for directory in ASSETS:
        if (directory / path).is_file():
            route.fulfill(path=directory / path)
            return
    route.abort()

with sync_playwright() as pw:
    browser = pw.chromium.launch(channel="msedge")
    cold = browser.new_page(viewport={'width':360,'height':700}, is_mobile=True)
    cold.route(ORIGIN+'**', serve)
    cold.add_init_script(FIXTURE + """
      const serveRead=KhAndroid.send.bind(KhAndroid), heldIndex=[];
      KhAndroid.send=(id,method,path,raw)=>{
        if(path==='/workbench/groups'||path==='/workbench/bootstrap') heldIndex.push(()=>serveRead(id,method,path,raw));
        else serveRead(id,method,path,raw);
      };
      window.indexReady=()=>heldIndex.length===2;
      window.finishEmptyIndex=()=>{groups.length=0;heldIndex.splice(0).forEach(reply=>reply())};
    """)
    cold.goto(ORIGIN+'mobile.html')
    cold.wait_for_function('indexReady()')
    cold.evaluate("applyWorkbenchTheme({id:'minimal',tokens:{}})")
    cold.locator('[data-filter=groups]').click()
    expect(cold.locator('#wb-rail-scroll')).not_to_contain_text('还没有协作群')
    cold.evaluate('finishEmptyIndex()')
    expect(cold.locator('#wb-rail-scroll')).to_contain_text('还没有协作群')
    cold.close()
    for skin, width in [('codex', 304), ('minimal', 360), ('wechat', 412)]:
        page = browser.new_page(viewport={'width':width,'height':690},is_mobile=True,has_touch=True,reduced_motion='reduce')
        page.set_default_timeout(15000)
        errors = []
        page.on('pageerror',lambda e: errors.append(str(e)))
        page.route(ORIGIN+'**',serve)
        page.add_init_script(FIXTURE)
        page.goto(ORIGIN+'mobile.html')
        page.evaluate("(skin)=>applyWorkbenchTheme({id:skin,tokens:{}})",skin)
        cards = page.locator('[data-action=select-group]')
        expect(cards.first).to_be_visible()
        icons = cards.evaluate_all('els=>Object.fromEntries(els.map(el=>[el.dataset.id,el.querySelector(".wb-group-emblem")?.innerHTML]))')
        assert len(set(icons.values())) == 5 and all(icons.values()), icons
        cards.locator('xpath=self::*[@data-id="g"]').first.click()
        page.evaluate("""() => {
            window.failBootstrap=true;
            document.querySelector('#mobile-status').addEventListener('click', () => {window.failBootstrap=false}, {once:true,capture:true});
            void KhWorkbench.reload();
        }""")
        expect(page.locator('#mobile-status button')).to_be_visible()
        page.locator('#mobile-status button').click()
        expect(page.locator('#mobile-status')).to_be_hidden()
        # All themes provide a gesture-safe, scrollable group menu and a themed confirm.
        page.locator('#mobile-more').click()
        sheet = page.locator('#mobile-sheet-root .mobile-action-sheet')
        expect(sheet.locator('.wb-group-emblem')).to_have_attribute('aria-label','并行协作，3 位成员')
        item_align = sheet.locator('.mobile-sheet-item').first.evaluate('el=>getComputedStyle(el).textAlign')
        assert (item_align == 'center') == (skin == 'wechat')
        sheet.locator('[data-detail-act=group-members]').click()
        expect(page.locator('#wb-form-group')).to_be_visible()
        page.locator('#wb-form-group [data-action=close-modal]').first.click()
        page.locator('#mobile-more').click()
        page.locator('[data-detail-act=group-brief]').click()
        expect(page.locator('#wb-brief-text')).to_be_visible()
        page.locator('#mobile-more').click()
        page.locator('[data-detail-act=group-brief]').click()
        page.evaluate("window.confirmResult=null; void KhMobileWorkbench.confirm('解散此测试群？','解散群组').then(v=>window.confirmResult=v)")
        page.evaluate('mobileBack()')
        page.wait_for_function('confirmResult===false')
        def switch_view(mode):
            page.locator('#mobile-group-layout [data-mode='+mode+']').click()
        def choose_member(index):
            page.locator('.wb-team-switch').click()
            nodes=page.locator('.wb-topo-node[role=button]')
            expect(nodes).to_have_count(3)
            nodes.nth(index).click()
        switch_view('split')
        cols = page.locator('.wb-split-col')
        expect(cols).to_have_count(3)
        box = page.locator('.wb-split-grid')
        body = page.locator('#wb-composer-input')
        pill = page.locator('#m-new-reply')
        def check(index):
            page.wait_for_function("i=>{const g=document.querySelector('.wb-split-grid');return Math.abs(g.scrollLeft-i*g.clientWidth)<1.1}",arg=index)
            expect(body).to_have_attribute('placeholder', '发给'+['存储','命令行','测试'][index]+'…')
            bounds = cols.nth(index).bounding_box()
            track = box.bounding_box()
            assert abs(bounds['x']-track['x'])<1.1 and abs(bounds['width']-track['width'])<1.1
        check(0)
        # Older WebViews can keep the outer scroller still when a touch began in the message text.
        def drag_text(index, dx, dy):
            cols.nth(index).locator('.wb-msg.is-agent').first.evaluate("""(el,[dx,dy])=>{
              const finger=(x,y)=>new Touch({identifier:8,target:el,clientX:x,clientY:y});
              const start=finger(220,200), end=finger(220+dx,200+dy);
              el.dispatchEvent(new TouchEvent('touchstart',{bubbles:true,touches:[start],changedTouches:[start]}));
              el.dispatchEvent(new TouchEvent('touchend',{bubbles:true,touches:[],changedTouches:[end]}));
            }""",[dx,dy])
        drag_text(0, -18, 130)
        check(0)
        drag_text(0, -170, 5)
        check(1)
        drag_text(1, 170, -3)
        check(0)
        expect(cols.nth(0).locator('.wb-msg.is-user')).to_contain_text('开始检查')
        mark = cols.nth(0).locator('.wb-msg.is-agent').first
        if skin == 'wechat':
            expect(mark.locator('.wx-av')).to_have_count(1)
            expect(cols.nth(0).locator('.wx-time').first).to_be_visible()
            expect(cols.nth(0).locator('.wb-msg.is-user .wx-av')).to_have_count(1)
        else:
            expect(mark.locator('.m-agent-head')).to_have_count(0)
            expect(mark.locator('.m-foot [data-action=copy-text]')).to_have_count(1)
        body.fill('存储草稿')
        field, plus, send = (page.locator(sel).bounding_box() for sel in
                              ('#wb-composer-input','#wb-g-composer .wb-cbar-plus','[data-action=send-group]'))
        mid = lambda el: el['y'] + el['height']/2
        if skin == 'codex':
            assert mid(field) < plus['y']
        else:
            assert abs(mid(field)-mid(plus)) < 6 and abs(mid(field)-mid(send)) < 6, (skin,field,plus,send)
            assert (plus['x'] < field['x']) == (skin == 'minimal')
        choose_member(2)
        check(2)
        choose_member(0)
        check(0)
        expect(body).to_have_value('存储草稿')
        expect(cols.nth(0).locator('.prev')).to_have_count(0)
        cols.nth(0).locator('.next').click()
        check(1)
        expect(body).to_have_value('')
        body.fill('命令行草稿')
        cols.nth(1).locator('.next').click()
        check(2)
        expect(cols.nth(2).locator('.next')).to_have_count(0)
        expect(body).to_have_value('')
        body.fill('测试任务')
        page.locator('[data-action=send-group]').click()
        page.wait_for_function("sent.length===1")
        assert page.evaluate("sent[0].targetThreadIds") == ['t2']
        assert page.evaluate("sent[0].text") == '测试任务'
        check(2)
        receipt = cols.nth(2).locator('.wb-outgoing')
        expect(receipt).to_contain_text('已派发')
        page.evaluate('mobileBack()')
        cards.locator('xpath=self::*[@data-id="g"]').first.click()
        check(2)
        expect(receipt).to_contain_text('测试任务')
        page.evaluate("""async()=>{entries.push({kind:'user',id:'delivered',threadId:'t2',requestId:'mobile-t2',
          text:'测试任务',role:'测试',backend:'codex',at:Date.now()});await KhWorkbench.reload()}""")
        expect(receipt).to_have_count(0)
        page.evaluate('reply(0); KhWorkbench.reload()')
        expect(pill).to_contain_text('存储')
        check(2)
        pill.click()
        check(0)
        expect(body).to_have_value('存储草稿')
        expect(pill).to_be_hidden()
        choose_member(1)
        check(1)
        expect(body).to_have_value('命令行草稿')
        assert '测试的第' not in cols.nth(1).inner_text()
        switch_view('timeline')
        stream=page.locator('#wb-stream')
        stream.evaluate("el=>el.scrollTop=0")
        page.wait_for_timeout(120)
        page.evaluate('reply(2); KhWorkbench.reload()')
        expect(pill).to_be_visible()
        assert stream.evaluate("el=>el.scrollHeight-el.clientHeight-el.scrollTop")>100
        pill.click()
        expect(pill).to_be_hidden()
        assert stream.evaluate("el=>el.scrollHeight-el.clientHeight-el.scrollTop")<=2
        # A topology selection also chooses that member as the timeline recipient.
        expect(body).to_have_value('命令行草稿')
        page.locator('.m-target-pill').click()
        page.locator('.m-target-pop [data-target=t1]').click()
        page.locator('[data-action=close-cpop]').click(position={'x':2,'y':2})
        expect(body).to_have_value('')
        body.fill('时间线未发送的任务')
        page.evaluate('mobileBack()')
        cards.locator('xpath=self::*[@data-id="g"]').first.click()
        expect(body).to_have_value('时间线未发送的任务')
        switch_view('split')
        choose_member(2)
        check(2)
        expect(body).to_have_value('')
        body.fill('第三位的跨重启草稿')
        page.evaluate("sessionStorage.hold='yes'")
        page.reload()
        page.evaluate("(skin)=>applyWorkbenchTheme({id:skin,tokens:{}})",skin)
        # Neither live request can return until released below.
        cards.locator('xpath=self::*[@data-id="g"]').first.click()
        check(2)
        expect(body).to_have_value('第三位的跨重启草稿')
        expect(cols.nth(2).locator('.wb-msg.is-agent').first).to_be_visible()
        # The native skin can arrive after cached history but before the full index.
        alternate = 'codex' if skin == 'minimal' else 'minimal'
        for current_skin in (alternate, skin):
            page.evaluate("(id)=>applyWorkbenchTheme({id,tokens:{}})", current_skin)
            expect(body).to_have_value('第三位的跨重启草稿')
            expect(cols.nth(2).locator('.wb-msg.is-agent').first).to_be_visible()
        page.evaluate("delete sessionStorage.hold; window.held.splice(0).forEach(resolve=>resolve())")
        expect(body).to_have_value('第三位的跨重启草稿')
        page.evaluate("""async()=>{setConflicts([{kind:'both',file:'shared.js',roles:['存储','测试']}]);await KhWorkbench.reload()}""")
        handoff = page.locator('[data-action=conflict-handoff]')
        handoff.click()
        sheet.locator('.mobile-sheet-cancel').click()
        expect(body).to_have_value('第三位的跨重启草稿')
        handoff.click()
        sheet.locator('[data-choice="1"]').click()
        check(1)
        assert body.input_value().startswith('命令行草稿\n请检查并衔接')
        assert 'shared.js' in body.input_value()
        page.evaluate("KhMobileWorkbench.goToMember('t2')")
        check(2)
        expect(body).to_have_value('第三位的跨重启草稿')
        page.evaluate("sessionStorage.qaUser='two'")
        page.reload()
        page.evaluate("(id)=>applyWorkbenchTheme({id,tokens:{}})", skin)
        cards.locator('xpath=self::*[@data-id="g"]').first.click()
        expect(body).to_have_value('')
        page.locator('#mobile-more').click()
        expect(page.locator('[data-detail-act=group-relays]')).to_have_count(0)
        page.evaluate('mobileBack();mobileBack()')
        cards.locator('xpath=self::*[@data-id="free"]').first.click()
        page.locator('#mobile-more').click()
        page.locator('[data-detail-act=group-relays]').click()
        target = page.locator('#wb-rly-to')
        expect(page.get_by_label('来源成员')).to_have_value('t0')
        expect(page.get_by_label('接收成员')).to_have_value('t1')
        target.click()
        page.locator('#mobile-sheet-root [data-choice]').nth(1).click()
        expect(target).to_have_value('t1')
        page.locator('#wb-rly-tpl').fill('请帮忙复核')
        page.locator('[data-action=add-relay-rule]').click()
        rule = page.locator('.wb-relay-rule-row')
        expect(rule).to_contain_text('请帮忙复核')
        instruction = page.locator('#wb-rly-tpl')
        expect(instruction).to_have_value('')
        instruction.fill('另一条仍在编辑的规则')
        instruction.evaluate("el=>{window.originalRuleField=el}")
        rule.locator('[data-action=toggle-relay-rule]').click()
        expect(rule).to_contain_text('已暂停')
        expect(instruction).to_have_value('另一条仍在编辑的规则')
        assert instruction.evaluate("el=>el===window.originalRuleField")
        rule.locator('[data-action=delete-relay-rule]').click()
        expect(rule).to_have_count(0)
        page.locator('#mobile-more').click()
        page.locator('[data-detail-act=group-relays]').click()
        body.fill('三人一起检查')
        page.evaluate("""window.nextResult={results:[{ok:true,threadId:'t0'},{ok:false,threadId:'t1',
          role:'命令行',delivery:'not_sent',error:'未提交'},{ok:true,threadId:'t2'}]}""")
        page.locator('[data-action=send-group]').click()
        page.locator('[data-action=restore-outgoing]').click()
        expect(body).to_have_attribute('data-draft-key','member:["free","t1"]')
        expect(body).to_have_value('三人一起检查')
        assert page.evaluate('sent.length') == 1
        page.locator('[data-action=send-group]').click()
        page.wait_for_function('sent.length===2')
        assert page.evaluate('sent[1].targetThreadIds') == ['t1']
        if skin == 'wechat':
            page.evaluate("async()=>{setMemberStatus(1,'running');await KhWorkbench.reload()}")
            page.locator('#mobile-more').click()
            expect(page.locator('[data-detail-act=stop-group]')).to_have_count(0)
            page.locator('.mobile-sheet-cancel').click()
        page.evaluate('async()=>{offerTestDispatch();await KhWorkbench.reload()}')
        page.locator('[data-action=relay-resolve][data-approve="1"][data-sug-id=plan]').click()
        expect(page.locator('#mobile-toast')).to_contain_text('已派发 1 位')
        expect(page.locator('#mobile-toast')).to_contain_text('命令行：测试未送达')
        # A connector can stay at the same cursor while the group disappears during a network interruption.
        page.wait_for_function('!!window.finishEventPoll')
        counts=page.evaluate('[window.eventPollCount, window.bootstrapCount]')
        page.evaluate("finishEventPoll(false);removeFixtureGroup('free')")
        page.wait_for_function("n=>window.eventPollCount>n",arg=counts[0])
        page.evaluate("finishEventPoll(true,{seq:1,events:[]})")
        page.wait_for_function("n=>window.bootstrapCount>n && !document.body.classList.contains('detail')",arg=counts[1])
        expect(cards.locator('xpath=self::*[@data-id="free"]')).to_have_count(0)
        assert not errors, errors
        print(skin, 'PASS',flush=True)
        page.close()
    browser.close()
