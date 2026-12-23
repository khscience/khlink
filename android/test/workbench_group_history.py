"""Group and aggregate history paging keeps its viewport and member boundaries."""
from playwright.sync_api import expect, sync_playwright
from workbench_latest_anchor import enter, split_view, wait_until

FIXTURE = r"""
for (const [index,id] of ids.entries()) {
  items[id]=Array.from({length:830},(_,i)=>({id:`${id}-${i+1}`,order:i+1,createdAt:10000+i*2+index,
    type:'agentMessage',text:`${id} 历史消息 ${i+1}，这里是便于阅读的测试内容。`}));
}
window.historyCalls=[]; window.threadHistoryCalls=[]; window.diskHistoryCalls=[]; window.delayHistory=false; window.releaseHistory=null; window.failHistory=false; window.emptyHistory=false;
window.appendHistoryLive=()=>items.editor.push({id:'editor-831',order:831,createdAt:11660,type:'agentMessage',text:'新的实时回复'});
const previousHistoryRequest=window.testRequest;
window.testRequest=async(method,path,body)=>{
  if (method==='CACHE') {
    diskHistoryCalls.push(path);
    return window.savedHistory?.[path] || null;
  }
  if (path.includes('/timeline?')) {
    const query=new URL(path,'http://test').searchParams;
    const requested=query.has('before') ? JSON.parse(query.get('before')) : null;
    if (requested) {
      historyCalls.push({...requested});
      if (window.failHistory) { window.failHistory=false; throw new Error('网络暂时断开'); }
      if (window.delayHistory) await new Promise(resolve=>{window.releaseHistory=resolve});
    }
    const limit=Number(query.get('limit'))||40;
    const chosen=members.filter(m=>!requested || Object.hasOwn(requested,m.threadId));
    const states=chosen.map(m=>{
      const all=items[m.threadId].filter(item=>!requested || item.order<requested[m.threadId]);
      const page=all.slice(-limit);
      return {...m,status:'idle',page,hasMore:all.length>page.length,
        oldestOrder:page[0]?.order??null,latestOrder:page.at(-1)?.order??null};
    });
    const entries=states.flatMap(({page,...m})=>page.map(v=>({...m,id:m.threadId+':'+v.id,
      at:v.createdAt,order:v.order,text:v.text,kind:'agent'}))).sort((a,b)=>a.at-b.at);
    if (requested && window.emptyHistory) { window.emptyHistory=false; entries.length=0; }
    const result = {group,members:states.map(({page,...m})=>m),entries,historyPage:!!requested,
      limitPerMember:limit,hasMore:states.some(m=>m.hasMore)};
    if (requested) (window.savedHistory ||= {})[path] = structuredClone(result);
    return result;
  }
  if (path.includes('/items?')) {
    const query=new URL(path,'http://test').searchParams,id=path.split('/')[3];
    if (query.has('before')) {
      threadHistoryCalls.push({id,before:Number(query.get('before'))});
      if (window.delayThreadPage) await new Promise(resolve=>{window.releaseThreadPage=resolve});
    }
    const all=items[id].filter(item=>!query.has('before') || item.order<Number(query.get('before')));
    const page=all.slice(-(Number(query.get('limit'))||120));
    const result={items:page,hasMore:all.length>page.length};
    if (query.has('before')) (window.savedHistory ||= {})[path] = structuredClone(result);
    return result;
  }
  return previousHistoryRequest(method,path,body);
};
"""


def scroll_near_top(page, selector):
    pane=page.locator(selector)
    pane.evaluate("e=>{e.scrollTop=0}")
    page.wait_for_timeout(150)
    box=pane.bounding_box()
    page.mouse.move(box['x']+box['width']/2,box['y']+box['height']/2)
    page.mouse.wheel(0,-120)
    return pane


def anchor(page, selector):
    return page.locator(selector).evaluate("""e=>{
      const r=e.getBoundingClientRect();
      const n=[...e.children].find(x=>x.dataset.groupEntry && x.getBoundingClientRect().bottom>r.top+2);
      return n && {id:n.dataset.groupEntry,top:n.getBoundingClientRect().top-r.top};
    }""")


def pull_down(page,selector):
    page.locator(selector).evaluate("""e=>{
      e.scrollTop=0;
      const touch=y=>new Touch({identifier:1,target:e,clientX:100,clientY:y});
      e.dispatchEvent(new TouchEvent('touchstart',{bubbles:true,touches:[touch(100)]}));
      e.dispatchEvent(new TouchEvent('touchmove',{bubbles:true,touches:[touch(150)]}));
      e.dispatchEvent(new TouchEvent('touchend',{bubbles:true,changedTouches:[touch(150)]}));
    }""")


def verify(page,skin):
    enter(page,skin,FIXTURE)
    if skin!='desktop':
        # Exercise a swipe that arrives before any speculative request.
        page.evaluate('KhMobileWorkbench.prepareHistory = () => {}')
    page.locator('.wb-rail [data-action=select-group][data-id=journal]').first.click()
    expect(page.locator('#wb-stream')).to_contain_text('editor 历史消息 830')
    assert page.evaluate('historyCalls.length')==0
    pane=page.locator('#wb-stream')
    pane.evaluate('e=>{e.scrollTop=0}')
    page.wait_for_timeout(150)
    original=anchor(page,'#wb-stream')
    assert original
    if skin=='wechat': pull_down(page,'#wb-stream')
    else: scroll_near_top(page,'#wb-stream')
    wait_until(page,'()=>historyCalls.length===1')
    wait_until(page,"()=>document.querySelector('#wb-stream')?.textContent.includes('editor 历史消息 671')")
    first=page.evaluate('historyCalls[0]')
    assert first=={'editor':791,'reviewer':791},(skin,first)
    assert page.locator('#wb-stream').evaluate("(e,id)=>!!e.querySelector('[data-group-entry=\"'+CSS.escape(id)+'\"]')",original['id'])
    observed=page.locator('#wb-stream').evaluate("""(e,id)=>{
      const node=e.querySelector('[data-group-entry="'+CSS.escape(id)+'"]');
      return node.getBoundingClientRect().top-e.getBoundingClientRect().top;
    }""",original['id'])
    assert abs(observed-original['top'])<35,(skin,'anchor',original,observed)
    page.evaluate('window.delayHistory=true')
    scroll_near_top(page,'#wb-stream')
    wait_until(page,'()=>historyCalls.length===2 && !!releaseHistory')
    page.evaluate("""async()=>{
      appendHistoryLive();
      await KhWorkbench.refreshCurrent();
    }""")
    page.evaluate('()=>{delayHistory=false;releaseHistory();releaseHistory=null}')
    wait_until(page,"()=>document.querySelector('#wb-stream')?.textContent.includes('editor 历史消息 551')")
    expect(page.locator('#wb-stream')).to_contain_text('新的实时回复')
    assert page.locator('#wb-stream').get_by_text('editor 历史消息 830，这里是便于阅读的测试内容。',exact=True).count()==1

    split_view(page,skin)
    if skin!='desktop': page.evaluate("KhMobileWorkbench.goToMember('editor')")
    editor='.wb-split-col-stream[data-reader=editor]'
    expect(page.locator(editor)).to_contain_text('editor 历史消息 551')
    scroll_near_top(page,editor)
    wait_until(page,'()=>historyCalls.length===3')
    wait_until(page,"()=>document.querySelector('.wb-split-col-stream[data-reader=editor]')?.textContent.includes('editor 历史消息 391')")
    assert page.evaluate('historyCalls[2]')=={'editor':551},(skin,page.evaluate('historyCalls[2]'))
    assert not page.locator('.wb-split-col-stream[data-reader=reviewer]').inner_text().count('reviewer 历史消息 391')
    if skin=='codex':
        page.evaluate('window.failHistory=true')
        scroll_near_top(page,editor)
        wait_until(page,'()=>historyCalls.length===4')
        button=page.locator(editor).locator('[data-action=group-load-more]')
        expect(button).to_have_text('加载失败，点击重试')
        button.click()
        wait_until(page,'()=>historyCalls.length===5')
        wait_until(page,"()=>document.querySelector('.wb-split-col-stream[data-reader=editor]')?.textContent.includes('editor 历史消息 231')")
        assert page.evaluate('historyCalls[3]')==page.evaluate('historyCalls[4]')=={'editor':391}
    if skin=='wechat':
        page.evaluate('window.emptyHistory=true')
        scroll_near_top(page,editor)
        # A raw page can contain only folded/omitted operations; the same pull
        # must advance to the next page without asking for another gesture.
        wait_until(page,'()=>historyCalls.length===5')
        wait_until(page,"()=>document.querySelector('.wb-split-col-stream[data-reader=editor]')?.textContent.includes('editor 历史消息 71')")
        assert page.evaluate('historyCalls.slice(3)')==[{'editor':391},{'editor':231}]
    if skin=='minimal':
        for n in range(3):
            before=page.evaluate('historyCalls.length')
            scroll_near_top(page,editor)
            wait_until(page,'n=>historyCalls.length>n',before)
            wait_until(page,"()=>!document.querySelector('[data-action=group-load-more][data-thread-id=editor]')?.disabled")
        expect(page.locator(editor)).to_contain_text('editor 历史消息 1')
        assert page.locator(editor).locator('[data-action=group-load-more]').count()==0
        page.evaluate('mobileBack()')
        page.locator('.wb-rail [data-action=select-thread][data-id=editor]').first.click()
        expect(page.locator('#wb-stream')).to_contain_text('新的实时回复')
        pull_down(page,'#wb-stream')
        wait_until(page,'()=>threadHistoryCalls.length===1')
        wait_until(page,"()=>document.querySelector('#wb-stream')?.textContent.includes('editor 历史消息 552')")
        assert page.evaluate('threadHistoryCalls[0]')=={'id':'editor','before':712}
    print('PASS',skin,'group and member paging, viewport, concurrent refresh, no duplicates',flush=True)


def verify_cached_page(page):
    enter(page,'minimal',FIXTURE)

    def open_reader(kind):
        page.evaluate('KhMobileWorkbench.prepareHistory = () => {}')
        row=page.locator('.wb-rail [data-action=select-'+kind+'][data-id='+('journal' if kind=='group' else 'editor')+']').first
        row.click()
        expect(page.locator('#wb-stream')).to_contain_text('editor 历史消息 830')

    def show_older(oldest):
        pull_down(page,'#wb-stream')
        expect(page.locator('#wb-stream')).to_contain_text(f'editor 历史消息 {oldest}')
        expect(page.locator('#wb-stream')).to_contain_text(f'editor 历史消息 {oldest+1}')

    def read_counts():
        return page.evaluate('() => [diskHistoryCalls.length, historyCalls.length+threadHistoryCalls.length]')

    def switch_reader():
        page.evaluate('mobileBack()')
        page.locator('.wb-rail [data-action=select-thread][data-id=reviewer]').first.click()
        expect(page.locator('#wb-stream')).to_contain_text('reviewer 历史消息 830')
        page.evaluate('mobileBack()')

    for kind in ('group','thread'):
        open_reader(kind)
        oldest=671 if kind=='group' else 551
        show_older(oldest)
        saved=page.evaluate('savedHistory')
        before=read_counts()
        switch_reader()
        open_reader(kind)
        show_older(oldest)
        assert read_counts()==before,(kind,'hot revisit',before,read_counts())
        page.reload()
        page.evaluate('saved => window.savedHistory=saved',saved)
        open_reader(kind)
        show_older(oldest)
        assert read_counts()==[1,0],(kind,'cold complete',read_counts())
        page.evaluate('mobileBack()')
        print('PASS',kind,'revisit from memory without disk or computer, new WebView from disk without computer',flush=True)
        if kind=='group':
            page.reload()
            page.evaluate("""saved=>{
                window.savedHistory=saved;
                const partial=Object.values(saved).find(p=>p.historyPage);
                partial.members=partial.members.filter(m=>m.threadId==='editor');
                partial.entries=partial.entries.filter(row=>row.threadId==='editor');
                partial.cachePartial=true;
                window.delayHistory=true;
            }""",saved)
            open_reader('group')
            pull_down(page,'#wb-stream')
            expect(page.locator('#wb-stream')).to_contain_text('editor 历史消息 671')
            expect(page.locator('#wb-stream')).not_to_contain_text('reviewer 历史消息 671')
            wait_until(page,'()=>!!releaseHistory')
            page.evaluate('()=>{delayHistory=false;releaseHistory()}')
            expect(page.locator('#wb-stream')).to_contain_text('reviewer 历史消息 671')
            expect(page.locator('#wb-stream')).to_contain_text('editor 历史消息 671')
            assert read_counts()==[1,1],('cold partial',read_counts())
            assert page.evaluate('historyCalls[0]')=={'reviewer':791}
            page.evaluate('mobileBack()')
            print('PASS partial disk hit paints the available member and only fetches the missing member',flush=True)


def verify_read_ahead(page):
    enter(page,'minimal',FIXTURE)
    group=page.locator('.wb-rail [data-action=select-group][data-id=journal]').first
    page.evaluate('window.delayHistory=true')
    group.click()
    expect(page.locator('#wb-stream')).to_contain_text('editor 历史消息 830')
    wait_until(page,'()=>historyCalls.length===1 && !!releaseHistory')
    page.evaluate("""()=>{
        window.originalReader=document.querySelector('#wb-stream');
        window.originalMessage=originalReader.querySelector('[data-group-entry="editor:editor-820"]');
    }""")
    expect(page.locator('#wb-stream')).not_to_contain_text('editor 历史消息 671')
    pull_down(page,'#wb-stream')
    page.wait_for_timeout(400)
    assert page.evaluate('historyCalls.length')==1
    page.evaluate('()=>{releaseHistory();releaseHistory=null}')
    expect(page.locator('#wb-stream')).to_contain_text('editor 历史消息 671')
    assert page.evaluate("originalReader===document.querySelector('#wb-stream') && originalMessage?.isConnected")
    wait_until(page,'()=>historyCalls.length===2 && !!releaseHistory')
    page.evaluate('()=>{releaseHistory();releaseHistory=null;delayHistory=false}')
    page.wait_for_timeout(450)
    assert page.evaluate('historyCalls.length')==2
    expect(page.locator('#wb-stream')).not_to_contain_text('editor 历史消息 551')
    pull_down(page,'#wb-stream')
    expect(page.locator('#wb-stream')).to_contain_text('editor 历史消息 551')
    assert page.evaluate("historyCalls.filter(c=>c.editor===671).length===1")
    split_view(page,'minimal')
    wait_until(page,"()=>historyCalls.some(c=>Object.keys(c).length===1 && c.editor===551)")
    assert page.evaluate("!historyCalls.some(c=>Object.keys(c).length===1 && c.reviewer===551)")
    page.evaluate('mobileBack()')
    page.evaluate('window.delayThreadPage=true')
    page.locator('.wb-rail [data-action=select-thread][data-id=editor]').first.click()
    wait_until(page,'()=>threadHistoryCalls.length===1 && !!releaseThreadPage')
    page.evaluate('mobileBack()')
    page.locator('.wb-rail [data-action=select-thread][data-id=reviewer]').first.click()
    expect(page.locator('#wb-stream')).to_contain_text('reviewer 历史消息 830')
    page.evaluate('()=>{delayThreadPage=false;releaseThreadPage()}')
    wait_until(page,"()=>threadHistoryCalls.some(c=>c.id==='reviewer')")
    pull_down(page,'#wb-stream')
    expect(page.locator('#wb-stream')).to_contain_text('reviewer 历史消息 551')
    expect(page.locator('#wb-stream')).not_to_contain_text('editor 历史消息')
    assert page.evaluate("threadHistoryCalls.filter(c=>c.id==='reviewer' && c.before===711).length===1")
    print('PASS one page ahead, shared in-flight and completed reads, stable reader and message, member and chat isolation',flush=True)


def verify_read_ahead_retry(page):
    enter(page,'codex',FIXTURE + "\nwindow.changeOldText=()=>{items.editor.find(row=>row.order===551).text='当前授权返回的历史正文'};")
    page.evaluate("""()=>{
        window.qaScope='one';
        KhAndroid.workbenchScope=()=>qaScope;
        KhMobileWorkbench.cachedHistory=async()=>null;
        window.failHistory=true;
    }""")
    page.locator('.wb-rail [data-action=select-group][data-id=journal]').first.click()
    wait_until(page,'()=>historyCalls.length===1')
    expect(page.locator('#wb-stream')).not_to_contain_text('加载失败')
    pull_down(page,'#wb-stream')
    expect(page.locator('#wb-stream')).to_contain_text('editor 历史消息 671')
    assert page.evaluate('historyCalls.filter(c=>c.editor===791).length')==2
    wait_until(page,"()=>Object.values(savedHistory).some(p=>p.entries.some(e=>e.threadId==='editor' && e.order===551))")
    page.evaluate("""()=>{
        qaScope='two';
        changeOldText();
    }""")
    pull_down(page,'#wb-stream')
    expect(page.locator('#wb-stream')).to_contain_text('当前授权返回的历史正文')
    assert page.evaluate('historyCalls.filter(c=>c.editor===671).length')==2
    print('PASS silent prefetch failure, foreground retry and scope change before consumption',flush=True)


def verify_sparse_thread(page):
    enter(page,'minimal',FIXTURE + """
    for (const item of items.editor) {
      if (item.order >= 391 && item.order < 711) {
        item.type='commandExecution';
        item.text='pwd';
      }
    }
    """)
    page.evaluate('KhMobileWorkbench.prepareHistory=()=>{}')
    page.locator('.wb-rail [data-action=select-thread][data-id=editor]').first.click()
    reader=page.locator('#wb-stream')
    expect(reader).to_contain_text('editor 历史消息 830')
    pull_down(page,'#wb-stream')
    wait_until(page,"()=>threadHistoryCalls.length===2 && !document.querySelector('[data-action=load-more]')?.disabled")
    assert page.evaluate('threadHistoryCalls.map(c=>c.before)')==[711,551]
    expect(reader).not_to_contain_text('editor 历史消息 390')
    pull_down(page,'#wb-stream')
    expect(reader).to_contain_text('editor 历史消息 231')
    assert page.evaluate('threadHistoryCalls.map(c=>c.before)')==[711,551,391]
    print('PASS one swipe crosses two folded pages and stops at the second cursor',flush=True)


def verify_thread_anchor(page, skin):
    enter(page,skin,FIXTURE)
    if skin!='desktop':
        page.evaluate('KhMobileWorkbench.prepareHistory=()=>{}')
    page.locator('.wb-rail [data-action=select-thread][data-id=editor]').first.click()
    reader=page.locator('#wb-stream')
    expect(reader).to_contain_text('editor 历史消息 830')
    reader.evaluate('e=>e.scrollTop=0')
    page.wait_for_timeout(200)
    before=reader.evaluate("""e=>{
      const row=e.querySelector('[data-history-key^="item:"]');
      window.beforeFirstRow=row;
      return row.getBoundingClientRect().top;
    }""")
    if skin=='desktop':
        reader.dispatch_event('wheel',{'deltaY':-120})
    else:
        pull_down(page,'#wb-stream')
    expect(reader).to_contain_text('editor 历史消息 551')
    page.wait_for_timeout(150)
    after=page.evaluate('()=>beforeFirstRow.isConnected ? beforeFirstRow.getBoundingClientRect().top : null')
    assert after is not None and abs(after-before)<2,(skin,before,after)
    print('PASS',skin,'thread first visible message remains anchored',before,after,flush=True)


def group_members(member_count):
    return """
    for (let i=members.length; i<MEMBER_COUNT; i++) {
      const id='member-'+i;
      threads.push({...threads[1],id,title:id});
      members.push({...members[1],threadId:id});
      items[id]=items.editor.map(item=>({...item,id:id+'-'+item.order,text:id+' 历史消息 '+item.order}));
    }
    """.replace('MEMBER_COUNT',str(member_count))
def verify_group_budget(page, member_count, expected_limit):
    enter(page,'minimal',FIXTURE+group_members(member_count))
    page.evaluate('KhMobileWorkbench.prepareHistory=()=>{}')
    page.locator('.wb-rail [data-action=select-group][data-id=journal]').first.click()
    reader=page.locator('#wb-stream')
    expect(reader).to_contain_text('editor 历史消息 830')
    pull_down(page,'#wb-stream')
    expect(reader).to_contain_text(f'editor 历史消息 {791-expected_limit}')
    expect(reader).not_to_contain_text(f'editor 历史消息 {790-expected_limit}')
    assert page.evaluate('Object.keys(historyCalls[0]).length')==member_count
    assert page.evaluate('Object.values(savedHistory)[0].entries.length')==expected_limit*member_count
    print('PASS',member_count,'merged readers use',expected_limit,'rows per member',flush=True)


def verify_cross_view(page):
    enter(page,'minimal',FIXTURE+group_members(3))
    page.evaluate('KhMobileWorkbench.prepareHistory=()=>{}')
    select=page.locator('.wb-rail [data-action=select-group][data-id=journal]').first

    def open_reader(member=None):
        select.click()
        mode='split' if member else 'timeline'
        page.locator(f'[data-action=group-mode][data-mode={mode}]:visible').first.click()
        if member:
            page.evaluate('id=>KhMobileWorkbench.goToMember(id)',member)
        selector=f'.wb-split-col-stream[data-reader="{member}"]' if member else '#wb-stream'
        expect(page.locator(selector)).to_contain_text(f'{member or "editor"} 历史消息 830')
        return selector

    def load(selector, expected):
        pull_down(page,selector)
        expect(page.locator(selector)).to_contain_text(expected)
        wait_until(page,"()=>!document.querySelector('[data-action=group-load-more]:disabled')")

    def leave_group():
        page.evaluate('mobileBack()')
        page.locator('.wb-rail [data-action=select-thread][data-id=reviewer]').first.click()
        expect(page.locator('#wb-stream')).to_contain_text('reviewer 历史消息 830')
        page.evaluate('mobileBack()')

    load(open_reader('editor'),'editor 历史消息 631')
    leave_group()
    reader=open_reader()
    load(reader,'editor 历史消息 711')
    expect(page.locator(reader)).not_to_contain_text('editor 历史消息 710')
    assert page.evaluate('historyCalls')==[{'editor':791},{'reviewer':791,'member-2':791}]

    leave_group()
    load(open_reader('reviewer'),'reviewer 历史消息 631')
    assert page.evaluate('historyCalls[2]')=={'reviewer':711}
    assert page.evaluate("Object.keys(savedHistory).filter(k=>k.includes('limit=80')).length")==2

    leave_group()
    reader=open_reader()
    load(reader,'editor 历史消息 711')
    load(reader,'member-2 历史消息 631')
    assert page.evaluate('historyCalls.length')==4
    assert page.evaluate('historyCalls[3]')=={'member-2':711}

    leave_group()
    reader=open_reader('member-2')
    disk=page.evaluate('diskHistoryCalls.length')
    load(reader,'member-2 历史消息 631')
    assert page.evaluate('historyCalls.length')==4 and page.evaluate('diskHistoryCalls.length')==disk
    load(reader,'member-2 历史消息 471')
    assert page.evaluate('historyCalls[4]')=={'member-2':631}
    print('PASS merged and split slice larger pages, join smaller pages and request only uncovered tails',flush=True)


def verify_pending_view_switch(page):
    enter(page,'minimal',FIXTURE+group_members(3))
    page.evaluate('window.delayHistory=true')
    page.locator('.wb-rail [data-action=select-group][data-id=journal]').first.click()
    wait_until(page,'()=>historyCalls.length===1 && !!releaseHistory')
    page.evaluate('KhMobileWorkbench.prepareHistory=()=>{}')
    split_view(page,'minimal')
    page.evaluate("KhMobileWorkbench.goToMember('editor')")
    reader='.wb-split-col-stream[data-reader=editor]'
    pull_down(page,reader)
    page.wait_for_timeout(200)
    assert page.evaluate('historyCalls.length')==1
    page.evaluate('()=>{delayHistory=false;releaseHistory()}')
    expect(page.locator(reader)).to_contain_text('editor 历史消息 631')
    assert page.evaluate('historyCalls')==[{'editor':791,'reviewer':791,'member-2':791},{'editor':711}]
    print('PASS pending merged read reused after selecting a split member and only the missing tail was fetched',flush=True)


def verify_rebuilt_history(page, kind):
    enter(page,'minimal',FIXTURE+"""
    window.rebuildEditorHistory=order=>{
        items.editor.find(item=>item.order===order).text='重建后的历史内容';
        // Mirror the native store's response to an authoritative history rebuild.
        for (const [key, p] of Object.entries(savedHistory)) {
            if (p.historyPage) {
                p.members=p.members.filter(m=>m.threadId!=='editor');
                p.entries=p.entries.filter(e=>e.threadId!=='editor');
                p.cachePartial=true;
            } else if (key.includes('/threads/editor/')) delete savedHistory[key];
        }
        sendEvent({type:'history.updated',threadId:'editor',payload:{threadId:'editor',fullHistory:true}});
    };
    """)
    page.evaluate('KhMobileWorkbench.prepareHistory=()=>{}')
    key='journal' if kind=='group' else 'editor'
    page.locator(f'.wb-rail [data-action=select-{kind}][data-id={key}]').first.click()
    expect(page.locator('#wb-stream')).to_contain_text('editor 历史消息 830')
    pull_down(page,'#wb-stream')
    order=671 if kind=='group' else 551
    old=f'editor 历史消息 {order}'
    expect(page.locator('#wb-stream')).to_contain_text(old)
    wait_until(page,'()=>pollReady()')
    page.evaluate('order=>rebuildEditorHistory(order)',order)
    expect(page.locator('#wb-stream')).not_to_contain_text(old)
    if kind=='group':
        expect(page.locator('#wb-stream')).to_contain_text('reviewer 历史消息 671')
    pull_down(page,'#wb-stream')
    expect(page.locator('#wb-stream')).to_contain_text('重建后的历史内容')
    expect(page.locator('#wb-stream')).not_to_contain_text(old)
    print('PASS',kind,'authoritative rebuild invalidates hot history',flush=True)


if __name__=='__main__':
    with sync_playwright() as manager:
        browser=manager.chromium.launch(channel='msedge',args=['--disable-gpu'])
        for skin in ('minimal','codex','wechat','desktop'):
            page=browser.new_page(viewport={'width':1080 if skin=='desktop' else 370,'height':800})
            page.set_default_timeout(15000)
            verify(page,skin)
            page.close()
        page=browser.new_page(viewport={'width':370,'height':800})
        verify_cached_page(page)
        page.close()
        page=browser.new_page(viewport={'width':370,'height':800})
        verify_read_ahead(page)
        page.close()
        page=browser.new_page(viewport={'width':370,'height':800})
        verify_read_ahead_retry(page)
        page.close()
        page=browser.new_page(viewport={'width':370,'height':800})
        verify_sparse_thread(page)
        page.close()
        for size,limit in [(3,80),(4,60),(5,40)]:
            page=browser.new_page(viewport={'width':370,'height':800})
            verify_group_budget(page,size,limit)
            page.close()
        for skin in ('codex','desktop'):
            page=browser.new_page(viewport={'width':1080 if skin=='desktop' else 370,'height':800})
            verify_thread_anchor(page,skin)
            page.close()
        page=browser.new_page(viewport={'width':370,'height':800})
        verify_cross_view(page)
        page.close()
        page=browser.new_page(viewport={'width':370,'height':800})
        verify_pending_view_switch(page)
        page.close()
        for kind in ('group','thread'):
            page=browser.new_page(viewport={'width':370,'height':800})
            verify_rebuilt_history(page,kind)
            page.close()
        browser.close()
