"""Desktop interaction regression. Run with Python Playwright and installed Microsoft Edge."""

import json, base64
from pathlib import Path
from playwright.sync_api import expect, sync_playwright

root = Path(__file__).resolve().parents[2]
sample = """
1. 准备
2. 配置
3. 核对
4. 预览
5. 确认
6. 文章
   - [公众号文章](article/公众号文章.md)
   - 文字
   - 表格
   - 附注
7. 配图
   - [配图目录](article/images/)
   - 封面
   - 图例
8. 检查
9. 完成
"""
png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9WGYo9AAAAAASUVORK5CYII="
with sync_playwright() as pw:
    b = pw.chromium.launch(channel="msedge", headless=True)
    p = b.new_page(viewport={"width": 1280, "height": 900}, reduced_motion="reduce")
    p.set_default_timeout(4500)
    errors = []
    p.on("pageerror", lambda e: errors.append(str(e)))
    p.add_init_script(
        "window.reply="
        + json.dumps(sample)
        + ";window.picture="
        + json.dumps("data:image/png;base64," + png)
        + ";"
        + r"""
 const setTimer=window.setInterval.bind(window);
 window.setInterval=(fn,ms,...args)=>{
   if(ms===15000 && fn.name==='refreshMini') window.pollUsageMini=fn;
   return setTimer(fn,ms,...args);
 };
 const ids=['claude','codex','pi','hermes','dsh','antigravity'];
 const threads=ids.map((id,i)=>({id,backend:id,title:i?id+' 对话':'文章与视频大纲',cwd:'I:/qa/'+id,status:'idle',updatedAt:Date.now()-i*10000}));
 window.addSearchFixtures=()=>{for(let i=0;i<100;i++)threads.push({id:'archive-'+i,backend:'dsh',title:'归档案例 '+i,cwd:'I:/qa/'+(i<65?'shared':'proj-'+i),status:'idle',updatedAt:1,pinned:i===99})};
 window.setManyPins=(many)=>threads.slice(6).forEach((t,i)=>{t.pinned=many && i<85});
 window.clearSearchFixtures=()=>threads.splice(ids.length);
 window.calls=[];window.historyItems={claude:[{id:'reply',type:'agentMessage',text:reply,createdAt:Date.now()}]};
 const prefs={codexMode:'background',claudeMode:'foreground',codexThreadModes:{},autoMinimizeForeground:true,streamReveal:true};
 window.__TAURI__={app:{getVersion:async()=>'0.3.6'},event:{listen:async(name,cb)=>{if(name==='workbench-event')(window.workbenchListeners||=new Set()).add(cb);return ()=>window.workbenchListeners?.delete(cb)}},core:{invoke:async(cmd,args={})=>{
 calls.push({cmd,route:args.route,path:args.relPath});
 if(cmd==='open_remote_controls'){
   if(Object.keys(args).length) throw Error("unexpected remote settings arguments");
   return new Promise((resolve,reject)=>{window.finishSettings=resolve;window.rejectSettings=reject});
 }
 if(cmd==='workbench_request'){
 const r=args.route;
 const stopMembers=(window.groupMembers || ['codex','hermes']).map(id=>({threadId:id,backend:id,role:id,title:id,status:threads.find(t=>t.id===id).status}));
 const stopGroup={id:'stop-test',name:'停止回归测试',members:stopMembers,log:[],...(window.groupOverrides||{})};
 window.emitStatus=(id,status)=>{
   threads.find(t=>t.id===id).status=status;
   for(const cb of workbenchListeners)cb({payload:{type:'thread.status',threadId:id,payload:{status}}});
 };
 if(r==='/workbench/groups/stop-test' && args.method==='DELETE'){window.deletedFixture=true;return {ok:true};}
 if(r==='/workbench/groups/stop-test/send' && window.holdGroupSend){
   window.sentGroupBody=args.body;
   return new Promise((resolve,reject)=>{window.acceptGroupSend=resolve;window.failGroupSend=()=>reject(new Error('测试发送失败'));});
 }
 if(r==='/workbench/groups/stop-test/members/new'){
   window.memberRequests=[...(window.memberRequests||[]),args.body];
   return new Promise((resolve,reject)=>{window.memberReply=()=>resolve({group:stopGroup,threadId:'added'});window.memberFailure=reject;});
 }
 if(r==='/workbench/groups/stop-test/members/codex' && args.method==='PATCH'){window.memberUpdate=args.body;return stopGroup}
 if(r.includes('/groups/stop-test/timeline')){
   if(window.holdGroupTimeline){window.holdGroupTimeline=false;await new Promise(resolve=>{window.releaseTimeline=resolve})}
   return {members:stopMembers,group:stopGroup,entries:window.groupEntries||[]};
 }
 if(r==='/workbench/command' && args.body.action==='thread.pin'){
   window.pinWrites=(window.pinWrites||0)+1;
   return new Promise(resolve=>{window.pinReceipt=(result)=>{
     const row=threads.find(t=>t.id===args.body.threadId);
     if(result.ok!==false && result.pinned===args.body.args.pinned)row.pinned=result.pinned;
     resolve({ok:true,result});
   }});
 }
 if(r==='/workbench/command' && args.body.action==='turn.stop'){
   window.stopCalls=[...(window.stopCalls||[]), args.body.threadId];
   window.stopReplies||={};
   return new Promise((resolve,reject)=>{stopReplies[args.body.threadId]={resolve,reject}});
 }
 if(r==='/workbench/groups')return {storageScope:'qa-workstation',groups:window.testStops?[stopGroup]:[]};
 if(r==='/workbench/bootstrap' && window.holdIndex)await new Promise(resolve=>{window.releaseIndex=()=>{window.holdIndex=false;resolve()}});
 if(r==='/workbench/bootstrap')return {storageScope:'qa-workstation',threads,prefs:structuredClone(prefs),groups:window.testStops?[stopGroup]:[],backends:ids.map(id=>({id,name:id,installed:true})),workspace:'I:/qa'};
 if(r==='/workbench/threads/codex/settings' && args.method==='POST' && args.body.driverMode){
   const driverMode=args.body.driverMode;
   if(driverMode==='auto')delete prefs.codexThreadModes.codex;else prefs.codexThreadModes.codex=driverMode;
   return {ok:true,driverMode,effectiveDriverMode:prefs.codexThreadModes.codex||prefs.codexMode};
 }
 if(r==='/workbench/threads')return {threads};
 if(r==='/workbench/backends/pi/options' && window.slowPicker){
   await new Promise(resolve=>{window.releasePicker=resolve});
   return {supported:true,models:[{id:'pi-model',label:'Pi'}]};
 }
 if(r==='/workbench/backends/dsh/options')return {supported:true,models:[{id:'dsh-model',label:'DeepSeek'}]};
 if(r.includes('/items?')){
    const id = r.split('/')[3];
    if(id==='hermes' && window.readingRows){
      const params=new URL('http://localhost'+r).searchParams;
      const before=params.has('before')?Number(params.get('before')):Infinity;
      const eligible=readingRows.filter(row=>row.order<before);
      const items=eligible.slice(-Number(params.get('limit')));
      const result={items:structuredClone(items),hasMore:eligible.length>items.length};
      if(window.holdHistory && before===Infinity){
        window.holdHistory=false;
        await new Promise(resolve=>{window.resumeHistory=resolve});
      }
      return result;
    }
    return {items:historyItems[id]||[],followups:window.queueFixtures?.[id]||[],question:window.testQuestions?.[id],approvals:window.testApprovals?.[id]||[]};
 }
 if(r==='/workbench/attachments'){
   await new Promise(resolve=>{window.releaseUpload=resolve});
   return {name:'one.png',path:'I:/qa/one.png',kind:'image',mimeType:'image/png',size:68};
 }
 if(r==='/workbench/broadcast-compare'){
   window.routePackets = [...(window.routePackets || []), args.body];
   return new Promise((resolve,reject)=>{window.finishRoute=resolve;window.failRoute=reject});
 }
 if(r==='/workbench/command' && args.body.action==='thread.newWithTurn' && window.signedOut && args.body.args.driverMode==='background'){
   if(!args.body.deliveryReceipt)throw new Error('missing delivery receipt request');
   return {ok:false,delivery:'not_sent',code:'CLAUDE_CLI_SIGNED_OUT',error:'Claude Code 后台尚未登录'};
 }
 if(r==='/workbench/command' && window.queueFixtures){
   window.queuePackets.push(args.body);
   return new Promise(resolve=>{window.finishQueue=result=>resolve({ok:true,result})});
 }
 if(r==='/workbench/command' && window.testQuestions){
   window.answerCalls=[...(window.answerCalls||[]),args.body];
   return new Promise(resolve=>{window.replyToAnswer=result=>resolve({ok:true,result})});
 }
 if(r==='/workbench/command'){window.packet=args.body.args;await new Promise((resolve,reject)=>{window.releaseSend=resolve;window.rejectSend=reject});return {ok:true,result:{accepted:true,threadId:'created-fixture'}};}
 return {};
 }
 if(cmd==='workbench_read_file'){
   if(args.markdownImage){
     if(args.cwd!=='I:/qa/claude' || args.relPath!=='article/images/cover.png') throw Error('配图路径错误');
     return {isImage:true,imageDataUrl:window.picture};
   }
   return args.relPath.endsWith('/')?{path:args.relPath,fullPath:args.cwd+'/'+args.relPath,isDir:true}:{path:args.relPath,fullPath:args.cwd+'/'+args.relPath,ext:'md',content:'文件预览\n\n![封面](images/cover.png)\n\n![远程](https://example.com/tracking.png)'};
 }
 if(cmd==='token_dashboard' && args.refresh===undefined){
   if(!window.miniFailed){window.miniFailed=true;throw Error('Initial scan unavailable');}
   return {totals:{today:{total:4321}}};
 }
 if(cmd==='token_dashboard' && window.usageFixture){
   const range=args.range;
   if(window.rejectUsage){window.rejectUsage=false;throw Error('Usage scan interrupted');}
   if(window.delayUsage===range){window.delayUsage=null;await new Promise(resolve=>window.resumeUsage=resolve);}
   return {range,projects:[{name:'range-'+range,total:18,agent:'codex'}]};
 }
 if(cmd==='workbench_list_files'){
   if(window.holdFiles){window.holdFiles=false;return new Promise(resolve=>window.finishFiles=()=>resolve({entries:[{name:'old.txt',path:'old.txt',depth:0}]}));}
   return {entries:[{name:'new.txt',path:'new.txt',depth:0}]};
 }
 if(cmd==='workbench_git_diff' && window.holdDiff){
   window.holdDiff=false;return new Promise(resolve=>window.finishDiff=()=>resolve({isRepo:true,files:[{path:'stale.txt',status:'?'}]}));
 }
 return {};
 }}};
 """
    )
    p.goto((root / "kh-link-desktop/src/index.html").as_uri())

    def click(sel):
        p.locator(sel).first.click()

    try:
        p.wait_for_selector("#wb-stream ol")
        click('#nav-settings')
        click('#settings-tab-account')
        manage = p.locator('#settings-remote-controls')
        if p.evaluate("/^Win/i.test(navigator.userAgentData?.platform || navigator.platform)"):
            expect(manage).to_have_text("远控授权")
            manage.click()
            expect(manage).to_be_disabled()
            manage.evaluate("el=>el.click()")
            assert p.evaluate("calls.filter(c=>c.cmd==='open_remote_controls').length") == 1
            p.evaluate("finishSettings()")
            expect(manage).to_be_enabled()
            manage.click()
            p.evaluate("rejectSettings('缺少授权工具')")
            expect(manage).to_be_enabled()
            expect(p.locator("#toast")).to_have_text("缺少授权工具")
        else:
            expect(manage).to_be_hidden()
        click('#settings-back')
        p.wait_for_selector("#wb-stream ol")
        driver = p.locator('[data-action=choose-codex-driver]')
        assert driver.count() == 0
        click('.wb-thread-row[data-id=codex]')
        expect(driver).to_have_text("后台运行")
        for target, expected in [('前台运行', '前台运行'), ('跟随工作台设置', '后台运行')]:
            driver.click()
            p.get_by_role('dialog', name='此对话的运行方式').get_by_role('button', name=target, exact=False).click()
            expect(driver).to_have_text(expected)
            p.evaluate("()=>KhWorkbench.reload()")
            expect(driver).to_have_text(expected)
        click('.wb-thread-row[data-id=claude]')
        assert driver.count() == 0
        p.evaluate("async()=>{addSearchFixtures(); await KhWorkbench.reload()}")
        composer = p.locator("#wb-composer-input")
        composer.fill("原会话草稿")
        rail = p.locator("#wb-rail-scroll")
        search = p.locator("#wb-search")
        assert rail.locator('.wb-thread-row[data-id="archive-99"]').count() == 1  # old pinned thread
        before = rail.evaluate("el=>{el.scrollTop=450;return el.scrollTop}")
        assert before > 0
        oldpin = rail.locator('.wb-thread-row[data-id="archive-99"]')
        oldpin.click(button="right")
        p.locator('#wb-ctx-menu').get_by_role("button", name="取消置顶", exact=True).click()
        assert oldpin.count()==0  # old unpinned thread goes beyond page one
        search.fill("归档案例 99")
        oldpin.click(button="right")
        pin_item = p.locator('#wb-ctx-menu button', has_text="置顶")
        assert pin_item.is_disabled()
        p.keyboard.press("Escape")
        p.evaluate("()=>KhWorkbench.reload()")
        oldpin.click(button="right")
        assert p.locator('#wb-ctx-menu button', has_text="置顶").is_disabled()
        p.keyboard.press("Escape")
        p.evaluate("pinReceipt({ok:false,reason:'验收模拟拒绝'})")
        p.wait_for_function("document.querySelector('.wb-thread-row[data-id=archive-99]')?.dataset.pinned==='true'")
        oldpin.click(button="right")
        p.locator('#wb-ctx-menu').get_by_role("button", name="取消置顶", exact=True).click()
        oldpin.click(button="right")
        assert p.locator('#wb-ctx-menu button', has_text="置顶").is_disabled()
        p.keyboard.press("Escape")
        p.evaluate("pinReceipt({pinned:false})")
        p.wait_for_function("document.querySelector('.wb-thread-row[data-id=archive-99]')?.dataset.pinned==='false'")
        assert p.evaluate("pinWrites")==2
        click("#wb-search-clear")
        before = rail.evaluate("el=>{el.scrollTop=450;return el.scrollTop}")
        for term, expected in [("反重力", 1), ("CC", 1), ("DeepSeek", 101)]:
            search.fill(term)
            # Time view initially exposes 80 of the matching DeepSeek conversations.
            assert rail.locator(".wb-thread-row").count() == min(expected,80)
            assert rail.evaluate("el=>el.scrollTop") == 0
        click("#wb-search-clear")
        assert search.evaluate("el=>document.activeElement===el")
        assert abs(rail.evaluate("el=>el.scrollTop") - before) < 2
        p.evaluate("async()=>{setManyPins(true);await KhWorkbench.reload()}")
        assert rail.locator('.wb-thread-row[data-id="claude"]').count()==1
        assert rail.locator('.wb-thread-row[data-id="archive-20"]').count()==0
        click('[data-bucket="time:pinned"]')
        assert rail.locator('.wb-thread-row[data-id="archive-20"]').count()==1
        p.evaluate("async()=>{setManyPins(false);await KhWorkbench.reload()}")
        grouping=p.locator("#wb-groupby")
        grouping.select_option("project")
        assert rail.locator('.wb-thread-row[data-id="archive-98"]').count() == 0
        click('[data-bucket="projects"]')
        assert rail.locator('.wb-thread-row[data-id="archive-98"]').count() == 1  # beyond 30 projects
        assert rail.locator('.wb-thread-row[data-id="archive-15"]').count() == 0
        click('[data-action="more-bucket"][data-bucket="project:shared"]')
        assert rail.locator('.wb-thread-row[data-id="archive-15"]').count() == 1
        grouping.select_option("agent")
        bucket=rail.locator('details[data-backend="dsh"]')
        bucket.locator('[data-action="more-bucket"]').click()
        assert bucket.locator('.wb-thread-row[data-id="archive-55"]').count() == 1
        bucket.locator("summary").click()
        p.wait_for_function("!document.querySelector('details[data-backend=dsh]').open")
        p.evaluate("()=>KhWorkbench.reload()")
        assert not bucket.evaluate("el=>el.open")
        search.fill("归档案例 77")
        assert bucket.evaluate("el=>el.open")
        click("#wb-search-clear")
        assert not bucket.evaluate("el=>el.open")
        grouping.select_option("time")
        p.keyboard.press("Control+k")
        palette = p.locator("#wb-palette-input")
        palette.fill("归案例 77")
        palette.evaluate("el=>{window.savedPalette=el;el.setSelectionRange(1,1)}")
        p.keyboard.insert_text("档")
        assert palette.evaluate("el=>el===savedPalette && el.selectionStart===2")
        assert palette.input_value() == "归档案例 77"
        palette.dispatch_event("keydown", {"key":"Enter","isComposing":True})
        assert palette.is_visible()
        palette.fill("根本不存在的会话")
        palette.press("Enter")
        assert palette.is_visible()
        palette.fill("归档案例 77")
        palette.press("Enter")
        p.wait_for_function("document.querySelector('#wb-composer-input')?.dataset.draftKey==='thread:archive-77'")
        search.fill("文章与视频大纲")
        row = rail.locator('.wb-thread-row[data-id="claude"]')
        row.focus()
        p.evaluate("()=>KhWorkbench.reload()")
        assert row.evaluate("el=>document.activeElement===el")
        row.press("Enter")
        assert composer.input_value()=="原会话草稿"
        composer.fill("")
        click("#wb-search-clear")
        p.evaluate("async()=>{clearSearchFixtures();await KhWorkbench.reload()}")
        p.wait_for_selector("#wb-stream ol")
        # 120 recent + 160 older + 45 oldest, so the second pull must load more rows.
        p.evaluate("""()=>{window.readingRows=Array.from({length:325},(_,i)=>({id:'r'+i,order:i,type:'agentMessage',createdAt:1700000000000,text:'阅读样例 '+i}));
            readingRows[206].text='阅读锚点\\n\\n```js\\nconst n = 42;\\n```';
            readingRows[206].images=[picture];
            Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:async text=>{window.copiedText=text}}})
        }""")
        p.evaluate("()=>KhWorkbench.selectThread('hermes')")
        anchor=p.locator('[data-history-key="item:r206"]')
        stream=p.locator('#wb-stream')
        stream.evaluate("el=>el.scrollTop=0")
        p.wait_for_timeout(100)
        p.evaluate("""()=>{const el=document.querySelector('[data-history-key="item:r206"]');window.readingAnchor=el;window.readingPhoto=el.querySelector('img.wb-thumb-img, .wb-img-thumb img');window.anchorTop=el.getBoundingClientRect().top}""")
        p.locator('#wb-stream [data-action="load-more"]').click()
        p.wait_for_selector('[data-history-key="item:r45"]',state='attached')
        assert p.locator('[data-history-key="item:r0"]').count()==0
        assert abs(anchor.evaluate("el=>el.getBoundingClientRect().top-anchorTop"))<3
        assert anchor.evaluate("el=>el===readingAnchor && !!readingPhoto && readingPhoto.isConnected")
        anchor.locator('[data-copy-code]').click()
        assert p.evaluate("copiedText.trim()") == "const n = 42;"
        anchor.locator('[data-action="open-lightbox"]').click()
        p.wait_for_selector('#chrome-side-drawer .cd-img-preview img')
        p.locator('[data-cd="image-zoom"]').click()
        p.evaluate("window.zoomedPhoto=document.querySelector('.cd-img-preview img')")
        p.evaluate("()=>KhWorkbench.reload()")
        assert p.locator('.cd-img-preview.is-zoomed img').evaluate("el=>el===zoomedPhoto")
        p.locator('#chrome-side-drawer [data-cd="close-side"]').click()
        p.evaluate("""()=>{const text=readingAnchor.querySelector('p').firstChild;
          const r=new Range();r.setStart(text,0);r.setEnd(text,4);const s=getSelection();s.removeAllRanges();s.addRange(r);
          readingRows[206].text += '\\n\\n修改后的注释';
          readingRows.push({id:'r325',order:325,type:'agentMessage',text:'新回复'});
        }""")
        p.evaluate("()=>KhWorkbench.reload()")
        assert p.evaluate("String(getSelection())")=="阅读锚点"
        assert anchor.evaluate("el=>el===readingAnchor && readingPhoto.isConnected")
        assert p.locator('[data-history-key="item:r45"]').count()==1
        assert p.locator('[data-history-key="item:r325"]').count()==1
        p.evaluate("getSelection().removeAllRanges()")
        p.wait_for_function("document.querySelector('[data-history-key=\"item:r206\"]').textContent.includes('修改后的注释')")
        p.locator('[data-action="load-more"]').click()
        p.wait_for_selector('[data-history-key="item:r0"]',state='attached')
        p.evaluate("()=>KhWorkbench.reload()")
        assert p.locator('[data-action="load-more"]').count()==0
        assert p.locator('#wb-stream [data-history-key^="item:"]').count()==326
        p.evaluate("()=>{window.holdHistory=true;window.olderReload=KhWorkbench.reload()}")
        p.wait_for_function("typeof window.resumeHistory==='function'")
        p.evaluate("()=>{readingRows[325].text='较新的快照';return KhWorkbench.reload()}")
        p.evaluate("()=>{resumeHistory();return olderReload}")
        assert p.locator('[data-history-key="item:r325"]').inner_text().find('较新的快照')>=0
        p.evaluate("()=>{window.readingRows=null;return KhWorkbench.selectThread('claude')}")
        ol = p.locator("#wb-stream ol").first
        assert ol.locator(":scope > li").count() == 9
        assert ol.locator(":scope > li:nth-child(6) > ul > li").count() == 4
        assert ol.locator(":scope > li:nth-child(7) > ul > li").count() == 3
        article = p.locator("#wb-stream .wb-file-link").first
        article.scroll_into_view_if_needed()
        article.click()
        p.wait_for_selector(".cd-code-row")
        assert "公众号文章" in p.evaluate(
            "calls.filter(c=>c.cmd==='workbench_read_file').at(-1).path"
        )
        click('[data-cd="file-toggle-md"]')
        p.wait_for_function("document.querySelector('.cd-document-image')?.naturalWidth===1")
        p.evaluate("window.previewCover=document.querySelector('.cd-document-image')")
        click('[data-cd="files-toggle-tree"]')
        assert p.evaluate("previewCover===document.querySelector('.cd-document-image')")
        assert p.evaluate("calls.filter(c=>c.path==='article/images/cover.png').length") == 1
        assert p.locator('.cd-md-preview img').count() == 1
        click('[data-cd="close-side"]')
        click('#wb-stream .wb-file-link[data-open-path$="/"]')
        p.wait_for_selector('.cd-empty [data-cd="file-reveal"]')
        p.evaluate("window.holdFiles=true")
        click('[data-cd="files-refresh"]')
        p.wait_for_function("typeof finishFiles==='function'")
        click('[data-tool="diff"]')
        p.evaluate("finishFiles()")
        assert p.locator('[data-cd="diff-refresh"]').is_visible(), 'Late file list replaced the Git drawer'
        p.evaluate("window.holdDiff=true")
        click('[data-cd="diff-refresh"]')
        p.wait_for_function("typeof finishDiff==='function'")
        click('[data-tool="files"]')
        p.evaluate("finishDiff()")
        assert p.locator('[data-cd="files-refresh"]').is_visible(), 'Late Git result replaced the files drawer'
        click('[data-cd="files-toggle-tree"]')
        p.evaluate("window.holdFiles=true; delete window.finishFiles")
        p.locator('#cd-files-search').fill('old')
        p.wait_for_function("typeof finishFiles==='function'")
        p.locator('#cd-files-search').fill('new')
        p.locator('[data-cd="file-open"][data-path="new.txt"]').wait_for()
        p.evaluate("finishFiles()")
        assert p.locator('[data-cd="file-open"][data-path="new.txt"]').is_visible(), 'Old query replaced newer files'
        click('[data-tool="diff"]')
        p.evaluate("window.holdDiff=true; delete window.finishDiff")
        click('[data-cd="diff-refresh"]')
        p.wait_for_function("typeof finishDiff==='function'")
        p.evaluate("()=>KhWorkbench.selectThread('codex')")
        p.evaluate("finishDiff()")
        assert p.locator('#chrome-diff-badge').is_hidden(), 'Old project replaced the current change count'
        assert 'stale.txt' not in p.locator('#chrome-side-content').inner_text()
        click('[data-tool="files"]')
        assert p.locator('.cd-file-tab').count() == 0, 'Files leaked from the other conversation'
        p.evaluate("()=>KhWorkbench.selectThread('claude')")
        click('[data-tool="files"]')
        click('[data-cd="file-cite"]')
        assert 'article/images/' in p.locator('#wb-composer-input').input_value()
        p.locator('#wb-composer-input').fill('')
        p.evaluate("()=>KhWorkbench.selectThread('claude')")
        click('[data-cd="close-side"]')
        click('[data-action="open-new-task"]')
        p.evaluate("window.slowPicker = true")
        p.locator("#wb-nt-backend").select_option("pi")
        p.wait_for_function("typeof window.releasePicker === 'function'")
        p.locator("#wb-nt-backend").select_option("dsh")
        p.wait_for_function("document.querySelector('#wb-nt-model option[value=dsh-model]')")
        p.evaluate("releasePicker()")
        p.wait_for_timeout(50)
        assert p.locator("#wb-nt-model option[value=dsh-model]").count() == 1
        assert p.locator("#wb-nt-model option[value=pi-model]").count() == 0
        click('#wb-form-new-task [data-action="close-modal"]')
        assert p.locator('[data-action="open-compare"]').count() == 0
        for action in ["open-new-task", "open-new-group", "open-group-plan"]:
            click('[data-action="' + action + '"]')
            p.wait_for_selector(".wb-modal")
            click('[data-action="close-modal"]')
        p.keyboard.press("Control+k")
        p.wait_for_selector("#wb-palette-input")
        p.keyboard.press("Escape")
        for tool in ["diff", "files", "sidechat", "terminal", "browser"]:
            click('[data-tool="' + tool + '"]')
            click('[data-tool="' + tool + '"]')
        p.evaluate("window.usageFixture=true")
        click("#nav-remote")
        assert p.evaluate("window.miniFailed") and p.locator("#token-mini").is_visible()
        p.evaluate("()=>pollUsageMini()")
        assert p.locator('#td-mini-total').inner_text().replace(',', '') == '4321'
        p.locator("#token-mini").press("Enter")
        assert p.locator("#usage-view").is_visible(), 'Remote usage card failed to navigate'
        p.evaluate("window.delayUsage='7d'")
        click('#usage-view [data-range="7d"]')
        p.wait_for_function("typeof window.resumeUsage==='function'")
        assert p.locator('[data-range="7d"]').get_attribute('aria-selected') == 'true'
        click('#usage-view [data-range="30d"]')
        p.locator('#td-projects').get_by_text('range-30d', exact=True).wait_for()
        p.evaluate("resumeUsage()")
        assert 'range-30d' in p.locator('#td-projects').inner_text()
        p.evaluate("window.rejectUsage=true")
        click('#td-refresh')
        p.locator('#td-scan').get_by_text('读取用量失败，可点击刷新重试。').wait_for()
        click('#td-refresh')
        p.wait_for_function("document.querySelector('#td-scan').textContent===''")
        click("#nav-workbench")
        for backend in ["pi", "hermes", "dsh", "antigravity", "codex", "claude"]:
            click('.wb-thread-row[data-id="' + backend + '"]')
        p.locator("#wb-attach-input").set_input_files(
            {
                "name": "one.png",
                "mimeType": "image/png",
                "buffer": base64.b64decode(png),
            }
        )
        p.wait_for_selector(".wb-attach-thumb img")
        p.locator("#wb-composer-input").fill("看看这张图")
        click('[data-action="send-message"]')
        p.wait_for_selector(".wb-outgoing img")
        assert "正在发送" in p.locator(".wb-outgoing").inner_text()
        assert "正在发送" in p.locator('.wb-thread-row[data-id="claude"]').inner_text()
        assert p.evaluate("window.packet === undefined")
        p.evaluate("releaseUpload()")
        p.wait_for_function("window.packet !== undefined")
        assert p.evaluate(
            "packet.text==='看看这张图' && packet.attachments.length===1 && packet.attachments[0].mimeType==='image/png'"
        )
        click('.wb-thread-row[data-id="codex"]')
        p.locator("#wb-composer-input").fill("下一条草稿")
        p.evaluate(
            "historyItems.claude.push({id:'echo',type:'userMessage',text:packet.text,images:[picture],requestId:packet.requestId});releaseSend()"
        )
        p.wait_for_timeout(150)
        assert p.locator("#wb-composer-input").input_value() == "下一条草稿"
        click('.wb-thread-row[data-id="claude"]')
        p.wait_for_selector("#wb-stream .is-user img")
        assert not p.locator(".wb-outgoing").count()
        assert p.locator("#wb-stream .is-user img").count() == 1
        p.locator("#wb-composer-input").fill("模拟发送失败")
        click('[data-action="send-message"]')
        p.locator("#wb-composer-input").fill("继续编辑")
        p.evaluate("rejectSend('连接中断')")
        click('[data-action="restore-outgoing"]')
        assert p.locator("#wb-composer-input").input_value() == "继续编辑\n模拟发送失败"
        # A queue request may already have started by the time its receipt arrives.
        click('.wb-thread-row[data-id="codex"]')
        p.evaluate("()=>{window.queueFixtures={codex:[]}; window.queuePackets=[]; emitStatus('codex','running')}")
        p.locator("#wb-composer-input").fill("现在已经开始")
        click('[data-action="send-queue"]')
        p.wait_for_function("queuePackets.length===1 && queuePackets[0].action==='followup.enqueue'")
        p.evaluate("finishQueue({accepted:true,queued:false})")
        p.wait_for_function("document.querySelector('.wb-outgoing [role=status]')?.textContent==='已提交'")
        p.evaluate("""()=>{historyItems.codex=[{id:'started',type:'userMessage',text:'现在已经开始',requestId:queuePackets[0].args.requestId}]}""")
        p.locator("#wb-composer-input").fill("等上一条做完")
        click('[data-action="send-queue"]')
        p.wait_for_function("queuePackets.length===2")
        p.evaluate("""()=>{queueFixtures.codex=[
          {id:queuePackets[1].args.requestId,state:'desktop_queued',text:'等上一条做完'},
          {id:'review',state:'uncertain',text:'核对上次消息',reason:'请检查目标会话'},
          {id:'sending',state:'dispatching',attachments:[{name:'一张图.png'}]},
          {id:'remote',state:'pending',origin:'desktop',text:'电脑上的消息'}];
          finishQueue({queued:true})}""")
        p.locator('.wb-queue-panel > summary').click()
        rows=p.locator('.wb-queue-row')
        waiting=rows.filter(has_text="等上一条做完")
        review=rows.filter(has_text="核对上次消息")
        waiting.get_by_role('button',name='取消').wait_for()
        assert not p.locator('.wb-outgoing').count()
        assert '已排队' in waiting.inner_text()
        assert review.get_by_role('button').all_text_contents()==['关闭提示']
        assert '请检查目标会话' in review.inner_text()
        assert rows.filter(has_text='一张图.png').get_by_role('button').count()==0
        assert rows.filter(has_text='电脑上的消息').get_by_role('button').count()==0
        waiting.get_by_role('button',name='立即引导').click()
        expect(waiting.get_by_role('status')).to_contain_text('正在提交')
        assert waiting.get_by_role('button',name='取消').is_disabled()
        p.evaluate("finishQueue({accepted:false,deferred:true,item:{reason:'等待当前操作结束'}})")
        p.wait_for_function("document.body.innerText.includes('等待当前操作结束')")
        waiting.get_by_role('button',name='取消').click()
        p.get_by_role('dialog').get_by_role('button',name='取消这条消息',exact=True).click()
        expect(waiting.get_by_role('status')).to_contain_text('正在取消')
        assert waiting.get_by_role('button',name='立即引导').is_disabled()
        p.evaluate("()=>{queueFixtures.codex.shift();finishQueue({cancelled:true})}")
        waiting.wait_for(state='detached')
        assert not p.locator('.wb-outgoing').count()
        # The connector can publish a start while its earlier queue acknowledgement is still in transit.
        p.locator("#wb-composer-input").fill("回执晚到")
        click('[data-action="send-queue"]')
        p.wait_for_function("queuePackets.length===5")
        p.evaluate("""()=>{const payload={id:queuePackets[4].args.requestId};
          for(const cb of workbenchListeners)cb({payload:{type:'followup.started',threadId:'codex',payload}})}""")
        p.wait_for_function("document.querySelector('.wb-outgoing [role=status]')?.textContent==='已提交'")
        p.evaluate("finishQueue({queued:true})")
        p.wait_for_function("!document.querySelector('[data-action=send-queue]').disabled")
        assert '已提交' in p.locator('.wb-outgoing').inner_text()
        review.get_by_role('button',name='关闭提示').click()
        p.wait_for_function("queuePackets.at(-1).action === 'workbench.queue.dismissUncertain'")
        click('.wb-thread-row[data-id="claude"]')
        p.evaluate("()=>{queueFixtures.codex.shift();finishQueue({cancelled:true,dismissed:true})}")
        assert p.locator("#wb-composer-input").input_value()=="继续编辑\n模拟发送失败"
        # An idle open Codex window can still own the writer. The collapsed queue must explain this.
        p.evaluate("""()=>{queueFixtures.codex=[{id:'held',state:'pending',text:'继续原对话',waitingForCodexWriter:true,
          reason:'另一个 Codex 窗口仍占用这条对话。'}];emitStatus('codex','idle')}""")
        click('.wb-thread-row[data-id="codex"]')
        panel = p.locator('.wb-queue-panel')
        expect(panel.locator('summary')).to_contain_text('等待 Codex 释放对话')
        if not panel.evaluate('p => p.open'):
            panel.locator('summary').click()
        expect(panel.locator('.wb-queue-reason')).to_contain_text('仍占用')
        before = p.evaluate('queuePackets.length')
        panel.get_by_role('button', name='用原窗口发送').click()
        assert p.evaluate('queuePackets.length') == before
        p.get_by_role('dialog').get_by_role('button', name='用原窗口发送', exact=True).click()
        p.wait_for_function("queuePackets.at(-1)?.args.sendViaWindowOnce === true")
        assert p.evaluate("queuePackets.at(-1).args.id") == 'held'
        p.evaluate("()=>{queueFixtures.codex=[];finishQueue({accepted:true})}")
        click('.wb-thread-row[data-id="claude"]')
        p.evaluate("""()=>{queueFixtures.codex=[{id:'ticket',state:'desktop_queued',text:'好的',queuedInOriginalCodex:true}];emitStatus('codex','idle')}""")
        click('.wb-thread-row[data-id="codex"]')
        expect(panel.locator('summary')).to_contain_text('原 Codex 对话已排队')
        if not panel.evaluate('p => p.open'):
            panel.locator('summary').click()
        expect(panel.get_by_role('button', name='取消', exact=True)).to_be_visible()
        assert panel.get_by_role('button', name='立即引导').count() == 0
        panel.get_by_role('button', name='用原窗口发送').click()
        p.get_by_role('dialog').get_by_role('button', name='用原窗口发送', exact=True).click()
        p.wait_for_function("queuePackets.at(-1)?.args.id === 'ticket' && queuePackets.at(-1).args.sendViaWindowOnce === true")
        p.evaluate("()=>{queueFixtures.codex=[];finishQueue({accepted:true})}")
        expect(panel).to_have_count(0)
        # A delayed partial receipt retires just the selected, confirmed rows.
        p.evaluate("""async()=>{queueFixtures.codex=[
          {id:'m1',state:'desktop_queued',text:'选择一'},
          {id:'m2',state:'desktop_queued',text:'选择二'}]
          await KhWorkbench.refreshCurrent()}""")
        if not panel.evaluate('p => p.open'):
            panel.locator('summary').click()
        all_button = panel.get_by_role('button', name='全部立即引导')
        all_button.click()
        p.wait_for_function("queuePackets.at(-1)?.action==='followup.steer_all'")
        assert p.evaluate("queuePackets.at(-1).args.ids") == ['m1','m2']
        expect(all_button).to_be_disabled()
        p.evaluate("""()=>{queueFixtures.codex.shift()
          queueFixtures.codex.push({id:'m3',state:'desktop_queued',text:'稍后新增'})
          finishQueue({accepted:true,acceptedCount:3,requestIds:['m1','foreign','m2'],deferred:true,
            remaining:[{id:'m2',threadId:'codex',state:'desktop_queued'},{id:'m1',threadId:'other',state:'pending'}]})}""")
        expect(p.locator('#toast')).to_contain_text('已提交 1 条')
        expect(rows.filter(has_text='选择一')).to_have_count(0)
        expect(rows.filter(has_text='选择二')).to_be_visible()
        expect(rows.filter(has_text='稍后新增')).to_be_visible()
        expect(all_button).to_be_enabled()
        p.evaluate("async()=>{queueFixtures.codex=[];await KhWorkbench.refreshCurrent()}")
        click('.wb-thread-row[data-id="claude"]')
        p.evaluate("()=>{delete window.queueFixtures;emitStatus('codex','idle')}")
        # Several workbench renders must still install only one document drop handler.
        p.evaluate("()=>KhWorkbench.reload()")
        p.evaluate("()=>KhWorkbench.reload()")
        click('[data-action="open-new-task"]')
        p.locator("#wb-form-new-task").evaluate("""el=>{
          const dt=new DataTransfer();
          dt.items.add(new File([Uint8Array.from(atob(picture.split(',')[1]),s=>s.charCodeAt(0))],'drop.png',{type:'image/png'}));
          el.dispatchEvent(new DragEvent('drop',{bubbles:true,cancelable:true,dataTransfer:dt}));
        }""")
        p.wait_for_selector("#wb-nt-chips img")
        assert p.locator("#wb-nt-chips img").count()==1
        p.evaluate("releaseUpload()")
        click('#wb-nt-chips [data-action="remove-attachment"]')
        assert not p.locator("#wb-nt-chips img").count()
        click('#wb-form-new-task [data-action="close-modal"]')
        # A new task has its own attachment list even when another chat has a draft.
        click('[data-action="open-new-task"]')
        prompt = p.locator("#wb-nt-prompt")
        prompt.fill("请识别图片")
        prompt.evaluate("""(el) => {
          const data = new DataTransfer();
          const bytes = Uint8Array.from(atob(picture.split(',')[1]), c => c.charCodeAt(0));
          data.items.add(new File([bytes], 'clipboard.png', {type:'image/png'}));
          el.dispatchEvent(new ClipboardEvent('paste', {bubbles:true, cancelable:true, clipboardData:data}));
        }""")
        p.wait_for_selector("#wb-nt-chips img")
        p.evaluate("window.packet = null")
        click('#wb-form-new-task [type="submit"]')
        p.wait_for_selector(".wb-nt-message")
        assert "请识别图片" in p.locator(".wb-nt-message").inner_text()
        assert p.evaluate("window.packet === null")
        click('#wb-form-new-task [data-action="close-modal"]')
        click('[data-action="open-new-task"]')
        p.wait_for_selector(".wb-nt-message")
        p.evaluate("releaseUpload()")
        p.wait_for_function("window.packet && packet.attachments.length === 1")
        assert p.evaluate("packet.text === '请识别图片' && packet.attachments[0].mimeType === 'image/png'")
        click('#wb-form-new-task [data-action="close-modal"]')
        p.evaluate("rejectSend('连接中断')")
        click('[data-action="open-new-task"]')
        p.wait_for_selector(".wb-nt-error")
        assert prompt.input_value() == "请识别图片"
        assert p.locator("#wb-nt-chips img").count() == 1
        assert p.locator("#wb-attach-chips img").count() == 0
        retry = p.locator('[data-action=nt-foreground-retry]')
        assert not retry.is_visible()
        p.locator('#wb-nt-backend').select_option('claude')
        p.locator('#wb-nt-mode').select_option('background')
        p.evaluate('window.signedOut=true')
        click('#wb-form-new-task [type="submit"]')
        retry.wait_for()
        assert '未发送' in p.locator('.wb-nt-error').inner_text()
        assert prompt.input_value()=='请识别图片' and p.locator('#wb-nt-chips img').count()==1
        prompt.fill("")
        p.evaluate("window.packet = null")
        retry.click()
        assert p.evaluate("packet.driverMode==='foreground' && packet.backend==='claude'")
        p.wait_for_function("window.packet && packet.text === '' && packet.attachments.length === 1")
        p.evaluate("releaseSend()")
        p.wait_for_selector("#wb-form-new-task", state="detached")
        p.wait_for_selector('.wb-thread-row.is-selected[data-id="created-fixture"]')
        p.wait_for_selector("#wb-stream .wb-outgoing img")
        assert "已提交" in p.locator("#wb-stream .wb-outgoing").inner_text()
        p.evaluate("historyItems['created-fixture']=[{id:'native-image',type:'userMessage',text:'请看图片',images:[picture]}]")
        click('.wb-thread-row[data-id="codex"]')
        click('.wb-thread-row[data-id="created-fixture"]')
        p.wait_for_selector("#wb-stream .is-user img")
        assert p.locator("#wb-stream .is-user img").count() == 1
        assert not p.locator("#wb-stream .wb-outgoing").count()
        click('[data-action="open-new-task"]')
        assert prompt.input_value() == ""
        assert p.locator("#wb-nt-chips img").count() == 0
        click('#wb-form-new-task [data-action="close-modal"]')
        # Existing comparison workflows still have a handler after their creation entry was retired.
        p.evaluate("KhWorkbench.openCreation('open-compare')")
        p.locator("#wb-cmp-prompt").fill("同时评估")
        form = p.locator("#wb-form-compare")
        form.locator("[type=submit]").click()
        assert form.get_attribute("aria-busy") == "true"
        form.evaluate("el => el.requestSubmit()")
        assert p.evaluate("routePackets.length") == 1
        form.locator(".wb-modal-foot [data-action=close-modal]").click()
        click('.wb-thread-row[data-id="dsh"]')
        p.locator("#wb-composer-input").fill("保留这段草稿")
        p.evaluate("finishRoute({group:{id:'fixture-group',name:'对比验收',members:[]},members:[{}],failures:[{label:'Claude',error:'离线'}]})")
        p.wait_for_function("document.querySelector('.wb-thread-row.is-selected')?.dataset.id==='dsh'")
        assert p.locator("#wb-composer-input").input_value() == "保留这段草稿"
        for name in ('拉入群组', '换一家接着聊', '切到原窗口', '刷新'):
            assert p.locator('#wb-stage-head').get_by_role('button', name=name, exact=True).count() == 0
        p.evaluate("async ()=>{window.testStops=true; await KhWorkbench.reload(); await KhWorkbench.selectThread('codex'); emitStatus('codex','running'); emitStatus('hermes','running')}")
        p.locator('#wb-composer-input').fill('原会话专用草稿')
        p.evaluate("window.holdGroupTimeline=true")
        click('[data-action=select-group][data-id=stop-test]')
        p.wait_for_function("typeof window.releaseTimeline==='function'")
        assert p.locator('#wb-composer-input').get_attribute('data-draft-key')=='group:stop-test'
        p.locator('#wb-composer-input').fill('等历史时写下的群消息')
        click('.wb-thread-row[data-id="codex"]')
        p.evaluate("releaseTimeline()")
        assert p.locator('#wb-composer-input').input_value()=='原会话专用草稿'
        click('[data-action=select-group][data-id=stop-test]')
        assert p.locator('#wb-composer-input').input_value()=='等历史时写下的群消息'
        click('.wb-thread-row[data-id="codex"]')
        stop = p.locator('[data-action=stop-turn]')
        stop.click()
        assert stop.is_disabled() and "正在停止" in stop.inner_text()
        stop.dispatch_event("click")
        assert p.evaluate("stopCalls") == ["codex"]
        p.evaluate("window.groupEntries=[{kind:'agent',id:'group-note',role:'成员',backend:'codex',threadId:'codex',text:'群内阅读样例'}]")
        click('[data-action=select-group][data-id=stop-test]')
        click('[data-action=open-new-member]')
        member=p.locator('#wb-form-new-member')
        member.get_by_role('button',name='新开对话').click()
        member.locator('summary').filter(has_text='职责与分工').click()
        member.locator('#wb-nm-note').fill('校对用词')
        member.locator('summary').filter(has_text='模型与会话设置').click()
        member.locator('#wb-nm-text').fill('请看集合时间')
        member.locator('[type=submit]').click()
        assert member.locator('[type=submit]').is_disabled()
        assert p.evaluate("memberRequests.length===1 && memberRequests[0].roleNote==='校对用词'")
        member.locator('button').filter(has_text='收起').click()
        p.evaluate("memberFailure('未能创建测试成员')")
        click('[data-action=open-new-member]')
        assert member.locator('#wb-nm-text').input_value()=='请看集合时间'
        assert member.locator('[role=alert]').inner_text()=='未能创建测试成员'
        member.locator('[type=submit]').click()
        p.evaluate("memberReply()")
        member.wait_for(state='detached')
        click('[data-action=open-member-settings][data-thread-id=codex]')
        settings=p.locator('#wb-form-member-settings')
        settings.locator('#wb-ms-note').fill('核对原始资料')
        settings.locator('[type=submit]').click()
        p.wait_for_function("window.memberUpdate?.roleNote==='核对原始资料'")
        p.wait_for_selector('#wb-stream .wb-msg-bubble p')
        p.evaluate("""()=>{const el=document.querySelector('#wb-stream .wb-msg-bubble p');const range=new Range();
           range.selectNodeContents(el);const sel=getSelection();sel.removeAllRanges();sel.addRange(range);
           groupEntries[0].text='群内更新内容';
        }""")
        p.evaluate("()=>KhWorkbench.reload()")
        assert p.evaluate("String(getSelection())")=='群内阅读样例'
        p.evaluate("getSelection().removeAllRanges()")
        p.wait_for_function("document.querySelector('#wb-stream')?.innerText.includes('群内更新内容')")
        member = p.locator('[data-action=stop-member][data-thread-id=codex]')
        assert member.is_disabled()
        assert p.locator('[data-action=stop-group]').count()==0
        click('[data-action=stop-member][data-thread-id=hermes]')
        assert p.evaluate("stopCalls") == ["codex", "hermes"]
        p.evaluate("stopReplies.hermes.resolve({result:{stopped:false,reason:'测试拒绝'}})")
        p.wait_for_selector('[data-action=stop-member][data-thread-id=hermes]:enabled')
        assert member.is_disabled()
        click('[data-action=group-more-menu]')
        p.get_by_role('dialog',name='群组菜单').get_by_role('button',name='共享简报与决策').click()
        p.locator('#wb-brief-text').fill('未保存的协作简报')
        p.evaluate("window.briefField=document.querySelector('#wb-brief-text')")
        p.evaluate("async()=>{await KhWorkbench.reload();emitStatus('hermes','idle')}")
        assert p.evaluate("briefField===document.querySelector('#wb-brief-text')")
        p.wait_for_selector('[data-action=stop-member][data-thread-id=hermes]', state="detached")
        assert p.locator('#wb-brief-text').input_value() == '未保存的协作简报'
        assert p.locator('[data-action=stop-group]').count()==0
        click('.wb-thread-row[data-id=dsh]')
        p.locator('#wb-composer-input').fill("停止回执期间的草稿")
        p.evaluate("stopReplies.codex.resolve({result:{interrupted:true}}); emitStatus('codex','idle')")
        assert p.locator('#wb-composer-input').input_value() == "停止回执期间的草稿"
        click('.wb-thread-row[data-id=codex]')
        p.wait_for_selector('[data-action=send-message]')
        assert stop.count() == 0
        p.evaluate("emitStatus('codex','running')")
        assert stop.is_enabled()
        p.evaluate("emitStatus('codex','idle');emitStatus('hermes','idle')")
        p.evaluate("""async()=>{
          const q=(call,i,title,options)=>({id:JSON.stringify(['request_user_input_async',call,i]),question:title,options});
          window.testQuestions={codex:{kind:'question',async:true,canSkip:true,questions:[
            q('call-one',0,'选哪种颜色？',['蓝色','红色']),q('call-two',0,'第一题',['甲','乙']),q('call-two',1,'第二题',['丙','丁'])
          ]},claude:{kind:'question',requestId:'cc-1',questions:[{id:'q',question:'茶还是水？',options:['茶','水']}]}};
          await KhWorkbench.selectThread('claude');
        }""")
        card = p.locator('[data-q-card]').first
        card.locator('[data-label="茶"]').click()
        assert card.locator('[data-label="茶"]').is_disabled(), (card.inner_text(), p.evaluate('window.answerCalls'))
        assert p.evaluate("answerCalls[0].args.answers[0].labels") == ['茶']
        p.evaluate("replyToAnswer({ok:false,reason:'选项已变化'})")
        p.wait_for_selector('[data-q-card] fieldset:enabled')
        assert '选项已变化' in card.inner_text()
        entry = card.locator('.wb-question-custom')
        entry.fill('自定义茶饮')
        entry.focus()
        p.evaluate("window.originalEntry=document.activeElement")
        p.evaluate("()=>KhWorkbench.reload()")
        assert p.evaluate("document.activeElement===originalEntry")
        entry.evaluate("el=>el.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',isComposing:true,bubbles:true}))")
        assert p.evaluate("answerCalls.length") == 1
        entry.press('Enter')
        assert p.evaluate("answerCalls.length===2 && answerCalls[1].args.answers[0].other==='自定义茶饮'")
        click('.wb-thread-row[data-id=codex]')
        p.evaluate("replyToAnswer({ok:true})")
        cards=p.locator('[data-q-card]')
        assert cards.count()==2
        assert cards.nth(0).locator('.wb-q-block').count()==1
        assert cards.nth(1).locator('.wb-q-block').count()==2
        cards.nth(0).locator('[data-label="蓝色"]').click()
        packet=p.evaluate("answerCalls.at(-1)")
        assert packet['action']=='turn.steer' and packet['threadId']=='codex'
        assert json.loads(packet['args']['text'].splitlines()[1])==[{
            "questionItemId":'["request_user_input_async","call-one",0]',"question":"选哪种颜色？","answer":"蓝色"}]
        p.evaluate("replyToAnswer({accepted:true})")
        cards.nth(1).locator('[data-action=answer-question-skip]').click()
        skip=p.evaluate("answerCalls.at(-1)")
        assert skip['action']=='codex.question.skip'
        assert [r['question'] for r in skip['args']['rows']]==['第一题','第二题']
        p.evaluate("replyToAnswer({skipped:[]})")
        p.wait_for_function("()=>document.querySelectorAll('[data-q-card]')[1].innerText.includes('尚未确认')")
        cards.nth(1).locator('[data-label="乙"]').click()
        cards.nth(1).locator('.wb-question-custom').nth(1).fill('第二题的答复')
        cards.nth(1).locator('[data-action=answer-question-submit]').click()
        assert [v['answer'] for v in json.loads(p.evaluate("answerCalls.at(-1).args.text").splitlines()[1])]==['乙','第二题的答复']
        p.evaluate("replyToAnswer({accepted:true})")
        p.evaluate("""async()=>{
          window.testQuestions={};
          window.testApprovals={codex:[{rpcId:'rpc-ui-test',request:{kind:'user_input',questions:[
            {id:'features',question:'选两项',multiSelect:true,options:[{label:'甲'},{label:'乙'}]},
            {id:'note',question:'备注',options:[]}
          ]}}]};
          await KhWorkbench.reload();
        }""")
        rpc=p.locator('[data-q-card][data-mode=rpc]')
        rpc.locator('[data-label=甲]').click()
        rpc.locator('[data-label=乙]').click()
        rpc.locator('.wb-question-custom').nth(1).fill('备注内容')
        rpc.locator('[data-action=answer-question-submit]').click()
        packet = p.evaluate("answerCalls.at(-1)")
        assert packet['action']=='approval.resolve' and packet['args']['rpcId']=='rpc-ui-test'
        assert packet['args']['answers']=={'features':{'answers':['甲','乙']},'note':{'answers':['备注内容']}}
        p.evaluate("replyToAnswer({resolved:true})")
        p.set_viewport_size({"width": 860, "height": 620})
        assert p.evaluate("document.documentElement.scrollWidth<=innerWidth")
        # Reopening a group or the workstation window must restore its recipient and text.
        p.evaluate("window.testStops=true; void KhWorkbench.reload()")
        group_row = '[data-action=select-group][data-id=stop-test]'
        click(group_row)
        click('[data-action=toggle-target][data-target=hermes]')
        p.locator('#wb-composer-input').fill('给 Hermes 的未发送草稿')
        p.locator('.wb-thread-row[data-id=codex]').first.click()
        click(group_row)
        assert p.locator('#wb-composer-input').input_value() == '给 Hermes 的未发送草稿'
        p.add_init_script('window.testStops=true; window.holdIndex=true')
        p.reload()
        click('#nav-workbench')
        click(group_row)
        p.wait_for_function("!!window.releaseIndex")
        assert p.locator('#wb-composer-input').input_value() == '给 Hermes 的未发送草稿'
        p.evaluate('releaseIndex()')
        p.wait_for_function("!!window.workbenchListeners?.size")
        assert p.locator('#wb-composer-input').input_value() == '给 Hermes 的未发送草稿'
        assert p.locator('[data-action=toggle-target][data-target=hermes]').evaluate("el=>el.classList.contains('is-selected')")
        # Pages are only kept for a known account.
        p.evaluate("window.khWorkbenchOwner=()=>'qa-workstation'")
        p.evaluate("""window.groupEntries=Array.from({length:60},(_,n)=>({kind:'agent',id:'r'+n,
          at:n+1,order:n,role:'成员',backend:'codex',threadId:'codex',text:'第'+n+'条验收回复'})); void KhWorkbench.reload()""")
        p.wait_for_function("document.querySelector('#wb-stream')?.innerText.includes('第59条验收回复')")
        p.locator('#wb-stream').evaluate('el=>el.scrollTop=0')
        p.evaluate("""window.groupEntries=[...groupEntries,{...groupEntries.at(-1),id:'r60',order:60,at:61,text:'最新验收回复'}];void KhWorkbench.reload()""")
        click('#m-new-reply')
        assert p.locator('#wb-stream').evaluate("el=>el.scrollHeight-el.clientHeight-el.scrollTop < 3")
        p.locator('.wb-thread-row[data-id=codex]').first.click()
        p.evaluate('window.holdGroupTimeline=true')
        click(group_row)
        p.wait_for_function("!!window.releaseTimeline")
        assert '最新验收回复' in p.locator('#wb-stream').inner_text()
        p.evaluate('releaseTimeline()')
        p.evaluate("async()=>{window.groupMembers=['codex','hermes','pi'];await KhWorkbench.reload()}")
        click('[data-action=toggle-target][data-target=all]')
        p.locator('#wb-composer-input').fill('一份尚未发送的全员草稿')
        click('[data-action=group-mode][data-mode=split]')
        expect(p.locator('.wb-member-window')).to_have_count(3)
        pane = p.locator('.wb-member-window[data-source-thread=hermes]')
        box = pane.locator('.wb-pane-input')
        expect(box).to_have_value('给 Hermes 的未发送草稿')
        p.locator('.wb-thread-row[data-id=codex]').first.click()
        click(group_row)
        expect(p.locator('[data-mode=split][aria-pressed=true]')).to_be_visible()
        # A member-targeted send in split view is visible before receipt and stays recoverable.
        p.evaluate("window.holdGroupSend=true")
        box.fill('只发给这一位')
        pane.locator('[data-action=send-pane]').click()
        p.wait_for_function("!!window.failGroupSend")
        pending = pane.locator('.wb-outgoing')
        assert '正在发送' in pending.inner_text() and '只发给这一位' in pending.inner_text()
        assert p.evaluate('sentGroupBody.targetThreadIds') == ['hermes']
        p.evaluate('failGroupSend()')
        pending.locator('[data-action=restore-outgoing]').click()
        assert box.input_value() == '只发给这一位'
        # A broadcast with partial delivery must restore only the missed recipient.
        click('[data-action=group-mode][data-mode=timeline]')
        shared = p.locator('#wb-composer-input')
        expect(shared).to_have_value('只发给这一位')
        click('[data-action=toggle-target][data-target=all]')
        expect(shared).to_have_value('一份尚未发送的全员草稿')
        shared.fill('请复核这次修改')
        click('[data-action=send-group]')
        p.evaluate("acceptGroupSend({results:[{ok:true,threadId:'pi'},{ok:true,threadId:'codex'},{ok:false,threadId:'hermes',role:'Hermes',error:'未送达'}]})")
        click('#wb-stream [data-action=restore-outgoing]')
        click('[data-action=group-mode][data-mode=split]')
        assert box.get_attribute('data-draft-key') == 'member:["stop-test","hermes"]'
        assert box.input_value() == '只发给这一位\n请复核这次修改'
        box.fill('等这段回复同步')
        pane.locator('[data-action=send-pane]').click()
        p.locator('.wb-thread-row[data-id=codex]').first.click()
        p.evaluate("acceptGroupSend({results:[{ok:true,threadId:'hermes',requestId:'echo-test'}]})")
        assert '等这段回复同步' not in p.locator('#wb-stream').inner_text()
        click(group_row)
        assert '等这段回复同步' in pending.inner_text()
        p.evaluate("""async()=>{groupEntries.push({id:'confirmed',kind:'user',threadId:'hermes',requestId:'echo-test',
          text:'等这段回复同步',at:Date.now()});await KhWorkbench.reload()}""")
        assert pending.count() == 0
        # Older connectors do not return delivery IDs. Previously visible copies and other members' messages cannot consume this send.
        box.fill('等这段回复同步')
        pane.locator('[data-action=send-pane]').click()
        p.evaluate("acceptGroupSend({results:[{ok:true,threadId:'hermes'}]})")
        expect(pending).to_contain_text('已派发')
        p.evaluate("""async()=>{groupEntries.push({id:'other-copy',kind:'user',threadId:'codex',text:'等这段回复同步',at:Date.now()});await KhWorkbench.reload()}""")
        assert pending.count() == 1
        p.evaluate("""async()=>{groupEntries.push({id:'legacy-confirmed',kind:'user',threadId:'hermes',text:'等这段回复同步',at:Date.now()});await KhWorkbench.reload()}""")
        assert pending.count() == 0
        click('[data-action=group-mode][data-mode=timeline]')
        box = shared
        p.evaluate("""async()=>{window.groupOverrides={mode:'teamwork',conflicts:[{kind:'both',file:'shared.js',roles:['codex','pi']}]};await KhWorkbench.reload()}""")
        box.fill('留给 Hermes 的草稿')
        click('[data-action=conflict-handoff]')
        click('dialog[open] button[value=cancel]')
        assert box.input_value() == '留给 Hermes 的草稿'
        click('[data-action=conflict-handoff]')
        p.locator('dialog[open] button').filter(has_text='pi（').click()
        p.wait_for_function("""document.querySelector('#wb-composer-input')?.dataset.draftKey==='member:["stop-test","pi"]'""")
        assert 'shared.js' in box.input_value()
        p.evaluate('async()=>{delete window.groupOverrides;await KhWorkbench.reload()}')
        click('[data-action=toggle-target][data-target=all]')
        box.fill('一份尚未发送的全员草稿')
        click('[data-action=toggle-target][data-target=hermes]')
        # Losing a recipient while editing must not turn that draft into a broadcast.
        p.evaluate("async()=>{window.groupMembers=['codex'];await KhWorkbench.reload()}")
        assert box.input_value() == '一份尚未发送的全员草稿', (box.input_value(), box.get_attribute('data-draft-key'))
        click('[data-action=group-mode][data-mode=split]')
        assert p.locator('.wb-split-col').count() == 1
        col_width, grid_width = p.locator('.wb-split-col').evaluate("e=>[e.clientWidth,e.parentElement.clientWidth]")
        assert col_width > grid_width * 0.85
        click('[data-action=group-more-menu]')
        p.get_by_role('dialog',name='群组菜单').get_by_role('button',name='成员管理').click()
        click('[data-action=delete-group]')
        click('dialog[open] button[value=cancel]')
        p.wait_for_function("!document.querySelector('dialog[open]')")
        assert not p.evaluate('window.deletedFixture')
        click('[data-action=delete-group]')
        click('dialog[open] button[value="0"]')
        p.wait_for_function('window.deletedFixture')
        print(
            "PASS renderer, file and folder clicks, three creation dialogs, full-history search, IME, archived-list paging, preserved scroll and focus, paginated history, reading selection, code copy, image zoom, group reading, reordered refreshes, five tools, three pages, six agents, queue receipts, guarded queue actions, member creation and role editing, delayed photo send, draft isolation, echo dedup, failure recovery, new task clipboard image, delayed upload, draft recovery, image-only retry, stop feedback, overlapping group cancellation, late receipts, Claude single-click answer, Codex async batches and skip, RPC multi-select, question drafts, minimum window"
        )
    finally:
        print("pageerrors", errors)
        b.close()
    assert not errors
