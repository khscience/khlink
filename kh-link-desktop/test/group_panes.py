"""Exercise independent desktop chat windows against a delayed, in-memory connector."""
from pathlib import Path
import re
import sys

from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / 'android/test'))
from workbench_latest_anchor import enter, split_view, wait_until


DRAFTS={
    'editor':'把草稿的恢复行为也加进回归检查。',
    'reviewer':'按现在这个间距排版就可以。',
    'qa':'再检查一下两个同类型 Agent 的草稿能否分别恢复。',
    'qa2':'附件是这次要核对的图标。'
}


FIXTURE = r"""
group.name='khLink 协作'; group.mode='teamwork';
const people=[
  ['editor','codex','小白','实现工程师','gpt-6.2-astra','草稿已经按成员保存。你可以同时给两位成员写消息，发送其中一条时，另一条会留在原窗口。'],
  ['reviewer','claude','小张','界面设计','claude-opus-5-5','四个窗口先按两行两列平铺。标题栏保留姓名和分工，模型与强度放在各自的输入框下方。'],
  ['qa','antigravity','小林','质量验证','gemini-4-neon','已经跑过拖动和缩放。下一步把窗口拖到相邻边缘，核对吸附后的间距。'],
  ['qa2','antigravity','小唐','测试工程师','gemini-4-neon-high','这轮分两组记录。\n- 窗口位置和尺寸能否恢复\n- 发送或切换模型时，会不会影响其他成员']
];
threads.splice(0); members.splice(0);
for(const [id,backend,name,role,model,text] of people){
  threads.push({id,backend,title:name,status:id==='qa'?'running':'idle',updatedAt:Date.now()});
  members.push({threadId:id,name,role,backend,model});
  items[id]=[];
  append(id,'userMessage',{editor:'给每位成员一个独立的输入区。',reviewer:'看一下四个窗口如何排布更清楚。',qa:'请覆盖拖动、缩放和吸附。',qa2:'记录本轮验收结果。'}[id]);
  if(id==='editor'||id==='qa')append(id,'commandExecution',id==='editor'?'检查草稿读写':'核对窗口边界');
  append(id,'agentMessage',text);
}
window.sentPackets=[];
window.releasePacket=(id)=>resolvers.get(id)({results:[{threadId:id,ok:true,requestId:'ack-'+id}]});
const resolvers=new Map();
const ordinary=window.testRequest;
window.testRequest=async(method,path,body)=>{
  if(path==='/workbench/attachments')return {kind:'image',name:body.name,mimeType:'image/png',path:'I:/qa/'+body.name};
  if(path.endsWith('/settings')){
    const person=people.find(p=>p[0]===path.split('/')[3]);
    return {current:{model:person[4],effort:'high'},backend:person[1],
      models:[{id:person[4],label:person[4],efforts:[{id:'high',label:'高'}]}],permissionModes:[]};
  }
  if(path==='/workbench/groups/journal/send'){
    sentPackets.push(body);
    return new Promise(resolve=>resolvers.set(body.targetThreadIds[0],resolve));
  }
  const memberPatch = method==='PATCH' && path.match(/^\/workbench\/groups\/([^/]+)\/members\/([^/]+)$/);
  if(memberPatch){
    const tid=decodeURIComponent(memberPatch[2]);
    const nextName=String(body?.name||'').trim();
    const target=members.find(m=>m.threadId===tid);
    if(!target)throw new Error('not found');
    if(nextName)target.name=nextName;
    if(body?.role!==undefined)target.role=String(body.role||'').trim()||target.role;
    group.members=members.map(m=>({...m}));
    return {...group,members:members.map(m=>({...m}))};
  }
  const result=await ordinary(method,path,body);
  if(path==='/workbench/bootstrap'||path==='/workbench/groups')result.storageScope='pane-workspace';
  if(path.includes('/timeline?')){
    for(const entry of result.entries){
      const raw=items[entry.threadId].find(it=>it.id===entry.id);
      if(raw.type==='commandExecution'){entry.kind='activity';entry.item={...raw,status:'completed'};}
    }
  }
  return result;
};
"""


def coordinates(locator):
    return locator.evaluate("""e=>{const r=e.getBoundingClientRect();
        return [Math.round(r.x),Math.round(r.y),Math.round(r.width),Math.round(r.height)]}""")


def drag(page, handle, dx, dy):
    x,y,w,h = coordinates(handle)
    page.mouse.move(x+w/2,y+h/2)
    page.mouse.down()
    page.mouse.move(x+w/2+dx,y+h/2+dy,steps=8)
    page.mouse.up()


def check(browser):
    page = browser.new_page(viewport={'width':1600,'height':960}, reduced_motion='reduce')
    errors = []
    page.on('pageerror', lambda e: errors.append(str(e)))
    enter(page, 'desktop', FIXTURE)
    group = page.locator('.wb-rail [data-action=select-group][data-id=journal]').first
    group.click()
    split_view(page, 'desktop')
    windows = page.locator('.wb-member-window')
    expect(windows).to_have_count(4)
    expect(page.locator('#wb-g-composer textarea:visible, [data-action=split-pick]:visible, .wb-mention-bar:visible')).to_have_count(0)
    expect(page.locator('#wb-stage-head .wb-team-mode-pill')).to_have_count(1)
    expect(page.locator('[data-wb-member-settings-kind=composer]:visible')).to_have_count(4)
    ids = ['editor','reviewer','qa','qa2']
    cols = [windows.locator(f'xpath=self::*[@data-source-thread="{i}"]') for i in ids]
    initial = [coordinates(c) for c in cols]
    for i, (x,y,w,h) in enumerate(initial):
        assert x >= 0 and y >= 0 and x+w <= 1602 and y+h <= 962 and w>280 and h>172, initial
        for a,b,c,d in initial[i+1:]:
            assert x+w<=a+1 or a+c<=x+1 or y+h<=b+1 or b+d<=y+1, initial
    for col,name,role,id in zip(cols,['小白','小张','小林','小唐'],['实现工程师','界面设计','质量验证','测试工程师'],ids):
        expect(col.locator('[data-pane-drag]')).to_contain_text(name)
        expect(col.locator('[data-pane-drag]')).to_contain_text(role)
        expect(col.locator('.wb-group-model')).to_have_attribute('data-thread-id',id)
    image = ROOT/'.build/group-panes/desktop-four-windows.png'
    image.parent.mkdir(parents=True,exist_ok=True)
    fields = [c.locator('.wb-pane-input') for c in cols]
    fields[2].fill(DRAFTS['qa'])
    page.screenshot(path=image)
    for field, id in zip(fields,ids):
        field.fill(DRAFTS[id])
    image_bytes=(ROOT/'kh-link-desktop/src/brand/agent_codex.png').read_bytes()
    cols[3].locator('input[type=file]').set_input_files({'name':'review.png','mimeType':'image/png','buffer':image_bytes})
    expect(cols[3].locator('.wb-attach-chips img')).to_be_visible()
    expect(cols[2].locator('.wb-attach-chips img')).to_have_count(0)
    fields[2].focus()
    page.evaluate('KhWorkbench.refreshCurrent()')
    expect(fields[2]).to_be_focused()
    for field,id in zip(fields,ids):
        expect(field).to_have_value(DRAFTS[id])
    cols[2].locator('.wb-group-model').click()
    settings=page.locator('#wb-form-member-settings')
    expect(settings).to_be_visible()
    expect(settings.locator('#wb-ms-model')).to_have_value('gemini-4-neon')
    settings.locator('[data-action=close-modal]').first.click()
    # The four textareas can submit concurrently to unique recipients even across two identical backends.
    fields[0].press('Enter')
    cols[1].locator('[data-action=send-pane]').click()
    fields[3].press('Enter')
    wait_until(page,'()=>sentPackets.length===3')
    packets=page.evaluate('sentPackets.map(p=>[p.targetThreadIds,p.text])')
    assert packets == [[[id], DRAFTS[id]] for id in ('editor','reviewer','qa2')], packets
    assert page.evaluate('sentPackets.map(p=>p.attachments.map(a=>a.name))') == [[],[],['review.png']]
    for i in (0,1,3):
        expect(fields[i]).to_have_value('')
    expect(fields[2]).to_have_value(DRAFTS['qa'])
    page.evaluate("['qa2','editor','reviewer'].forEach(releasePacket)")
    for i in (0,1,3):
        expect(cols[i].locator('.wb-outgoing')).to_contain_text(DRAFTS[ids[i]])
    # Reopen through the sidebar to exercise persistence through the normal view lifecycle.
    page.locator('.wb-rail [data-action=select-thread][data-id=editor]').first.click()
    group.click()
    expect(fields[2]).to_have_value(DRAFTS['qa'])
    cols[0].locator('[data-pane-drag]').focus()
    drag(page, cols[0].locator('[data-pane-drag]'), 58, 42)
    moved=coordinates(cols[0])
    assert moved[0]-initial[0][0]>25 and moved[1]-initial[0][1]>20, (initial,moved)
    drag(page, cols[0].locator('[data-pane-resize]'), -75, -28)
    resized=coordinates(cols[0])
    assert resized[2] < moved[2]-35, (moved,resized)
    page.screenshot(path=image.with_name('desktop-free-windows.png'))
    drag(page, cols[0].locator('[data-pane-drag]'),initial[0][0]-resized[0]+4,initial[0][1]-resized[1]+3)
    snapped=coordinates(cols[0])
    assert max(abs(snapped[i]-initial[0][i]) for i in (0,1))<=1, (snapped,initial)
    expect(page.locator('#wb-g-collab')).to_have_count(0)
    topo = page.locator('.wb-rail .wb-group-card.is-selected .wb-rail-topo-slot')
    topo.locator('.wb-topo-node[data-id=qa2]').click()
    expect(fields[3]).to_be_focused()
    expect(topo.locator('.wb-topo-node[data-id=qa2]')).to_have_class(re.compile(r'is-selected'))
    fields[0].click()
    expect(fields[0]).to_be_focused()
    expect(topo.locator('.wb-topo-node[data-id=editor]')).to_have_class(re.compile(r'is-selected'))
    expect(topo.locator('.wb-topo-node[data-id=qa2]')).not_to_have_class(re.compile(r'is-selected'))
    page.reload()
    page.evaluate("KhProfiles.navigate('workbench');KhWorkbench.reloadIndex()")
    group.click()
    expect(fields[2]).to_have_value(DRAFTS['qa'])
    restored=coordinates(cols[0])
    assert max(abs(a-b) for a,b in zip(restored,snapped))<=2, (restored,snapped)
    page.locator('[data-action=group-more-menu]').click()
    page.get_by_role('button',name='恢复平铺布局').click()
    expect(page.locator('dialog.wb-confirm-dialog')).to_have_count(0)
    wait_until(page, f"()=>Math.abs(document.querySelector('.wb-member-window[data-source-thread=editor]').getBoundingClientRect().width - {initial[0][2]}) <= 2")
    reset=coordinates(cols[0])
    assert max(abs(a-b) for a,b in zip(reset,initial[0]))<=2, (reset,initial)
    page.set_viewport_size({'width':860,'height':720})
    expect(page.locator('.wb-pane-board.is-narrow')).to_be_visible()
    narrow=[coordinates(c) for c in cols]
    assert len({r[0] for r in narrow})==1 and all(narrow[i+1][1]>=narrow[i][1]+narrow[i][3] for i in range(3)),narrow
    fields[3].click()
    expect(fields[3]).to_be_focused()
    page.set_viewport_size({'width':1600,'height':960})
    expect(page.locator('.wb-pane-board.is-narrow')).to_have_count(0)
    expect(fields[2]).to_have_value(DRAFTS['qa'])
    page.get_by_role('button',name='串行显示').click()
    expect(page.locator('.wb-member-window')).to_have_count(0)
    expect(page.locator('#wb-g-composer textarea')).to_be_visible()
    # Serial mode polish: single emblem in header, no fake blue '选择成员' pill in teamwork,
    # and clicking mention pills immediately updates selection highlight even with focus inside composer.
    expect(page.locator('#wb-stage-head svg.wb-group-emblem')).to_have_count(1)
    expect(page.locator('#wb-g-composer [data-action=toggle-target][data-target=all]')).to_have_count(0)
    pill_qa2 = page.locator('#wb-g-composer [data-action=toggle-target][data-target=qa2]')
    pill_editor = page.locator('#wb-g-composer [data-action=toggle-target][data-target=editor]')
    pill_reviewer = page.locator('#wb-g-composer [data-action=toggle-target][data-target=reviewer]')
    # Clear the prior topology-selected target (qa2), then pick editor -> reviewer.
    expect(pill_qa2).to_have_class(re.compile(r'is-selected'))
    pill_qa2.click()
    expect(pill_qa2).not_to_have_class(re.compile(r'is-selected'))
    expect(page.locator('#wb-g-composer [data-action=send-group]')).to_have_text('先选成员')
    pill_editor.click()
    expect(pill_editor).to_have_class(re.compile(r'is-selected'))
    expect(page.locator('#wb-g-composer [data-action=send-group]')).to_have_text('发送给 小白')
    pill_reviewer.click()
    expect(pill_editor).to_have_class(re.compile(r'is-selected'))
    expect(pill_reviewer).to_have_class(re.compile(r'is-selected'))
    expect(page.locator('#wb-g-composer [data-action=send-group]')).to_have_text('发送给 2 位')
    serial_shot = ROOT/'.build/member452/desktop-serial-after.png'
    serial_shot.parent.mkdir(parents=True, exist_ok=True)
    page.screenshot(path=serial_shot)

    # New Tabbed Mode (标签页显示): member tab bar, full-width single-member stream,
    # independent drafts shared with split mode, topology sync, and keyboard tab navigation.
    page.get_by_role('button', name='标签页显示').click()
    expect(page.locator('#wb-g-head [data-mode=tabs]')).to_have_attribute('aria-pressed', 'true')
    tabs = page.locator('#wb-g-drawers .wb-gtab-btn[role=tab]')
    expect(tabs).to_have_count(4)
    expect(page.locator('#wb-g-drawers .wb-member-strip')).to_have_count(0)
    # Switch to qa tab: preserves qa's existing draft from split mode and shows only qa's messages.
    tabs.nth(2).click()
    expect(tabs.nth(2)).to_have_attribute('aria-selected', 'true')
    expect(page.locator('#wb-stream')).to_contain_text('已经跑过拖动和缩放')
    expect(page.locator('#wb-stream')).not_to_contain_text('草稿已经按成员保存')
    expect(page.locator('#wb-composer-input')).to_have_value(DRAFTS['qa'])
    expect(page.locator('#wb-g-composer [data-action=send-group]')).to_have_text('发送给 小林')
    expect(topo.locator('.wb-topo-node[data-id=qa]')).to_have_class(re.compile(r'is-selected'))
    page.screenshot(path=ROOT/'.build/member452/desktop-tabs-mode.png')
    # Clicking a member in sidebar topology while in tabs mode stays in tabs mode and switches tab.
    topo.locator('.wb-topo-node[data-id=reviewer]').click()
    expect(page.locator('#wb-g-head [data-mode=tabs]')).to_have_attribute('aria-pressed', 'true')
    expect(tabs.nth(1)).to_have_attribute('aria-selected', 'true')
    expect(page.locator('#wb-stream')).to_contain_text('四个窗口先按两行两列平铺')
    # Keyboard ArrowRight moves to next tab.
    tabs.nth(1).focus()
    page.keyboard.press('ArrowRight')
    expect(tabs.nth(2)).to_have_attribute('aria-selected', 'true')
    # Sending from tab dispatches only to active tab member.
    sent_before = page.evaluate('sentPackets.length')
    page.locator('#wb-composer-input').press('Enter')
    wait_until(page, f'()=>sentPackets.length==={sent_before + 1}')
    last_pkt = page.evaluate('sentPackets.at(-1)')
    assert last_pkt['targetThreadIds'] == ['qa'] and last_pkt['text'] == DRAFTS['qa'], last_pkt
    page.evaluate("releasePacket('qa')")
    # Reload restores tabs mode and active tab.
    page.reload()
    page.evaluate("KhProfiles.navigate('workbench');KhWorkbench.reloadIndex()")
    group.click()
    expect(page.locator('#wb-g-head [data-mode=tabs]')).to_have_attribute('aria-pressed', 'true')
    expect(page.locator('#wb-g-drawers .wb-gtab-btn[role=tab]').nth(2)).to_have_attribute('aria-selected', 'true')

    # Group member rename: active tab pencil button + duplicate name guard + sync across UI.
    page.locator('#wb-g-drawers .wb-gtab-item.is-active [data-action=rename-member]').click()
    rm_form = page.locator('#wb-form-rename-member')
    expect(rm_form).to_be_visible()
    rm_input = rm_form.locator('#wb-rm-name')
    expect(rm_input).to_have_value('小林')
    # Duplicate sibling name is blocked before sending PATCH.
    rm_input.fill('小张')
    rm_form.locator('[type=submit]').click()
    expect(rm_form).to_be_visible()
    # Valid new name persists and syncs tab, composer, topology and sidebar card.
    rm_input.fill('林核对')
    rm_form.locator('[type=submit]').click()
    expect(rm_form).to_have_count(0)
    expect(page.locator('#wb-g-drawers .wb-gtab-btn[role=tab]').nth(2)).to_contain_text('林核对')
    expect(page.locator('#wb-g-composer [data-action=send-group]')).to_have_text('发送给 林核对')
    expect(topo.locator('.wb-topo-node[data-id=qa] .wb-topo-label')).to_contain_text('林核对')

    # Sidebar topology node right-click opens member menu (not group menu) and renames member.
    topo.locator('.wb-topo-node[data-id=reviewer]').click(button='right')
    ctx = page.locator('.wb-ctx-menu')
    expect(ctx).to_be_visible()
    expect(ctx).to_contain_text('重命名成员')
    expect(ctx).not_to_contain_text('归档')
    ctx.get_by_role('button', name='重命名成员').click()
    expect(rm_form).to_be_visible()
    rm_form.locator('#wb-rm-name').fill('张设计')
    rm_form.locator('[type=submit]').click()
    expect(rm_form).to_have_count(0)
    expect(page.locator('#wb-g-drawers .wb-gtab-btn[role=tab]').nth(1)).to_contain_text('张设计')
    expect(topo.locator('.wb-topo-node[data-id=reviewer] .wb-topo-label')).to_contain_text('张设计')

    # Split mode window header reflects renamed members and supports pencil rename button.
    page.get_by_role('button', name='并排显示').click()
    expect(page.locator('.wb-member-window[data-source-thread=qa] [data-pane-drag] strong')).to_have_text('林核对')
    expect(page.locator('.wb-member-window[data-source-thread=reviewer] [data-pane-drag] strong')).to_have_text('张设计')
    page.locator('.wb-member-window[data-source-thread=editor] [data-action=rename-member]').click()
    expect(rm_form).to_be_visible()
    rm_form.locator('#wb-rm-name').fill('白实现')
    rm_form.locator('[type=submit]').click()
    expect(rm_form).to_have_count(0)
    expect(page.locator('.wb-member-window[data-source-thread=editor] [data-pane-drag] strong')).to_have_text('白实现')
    expect(topo.locator('.wb-topo-node[data-id=editor] .wb-topo-label')).to_contain_text('白实现')

    # Serial mode member chip right-click renames member and updates mention pills.
    page.get_by_role('button', name='串行显示').click()
    page.locator('#wb-g-drawers .wb-member-chip[data-thread-id=qa2]').click(button='right')
    expect(ctx).to_be_visible()
    ctx.get_by_role('button', name='重命名成员').click()
    expect(rm_form).to_be_visible()
    rm_form.locator('#wb-rm-name').fill('唐测试')
    rm_form.locator('[type=submit]').click()
    expect(rm_form).to_have_count(0)
    expect(page.locator('#wb-g-drawers .wb-member-chip[data-thread-id=qa2]')).to_contain_text('唐测试')
    expect(page.locator('#wb-g-composer [data-action=toggle-target][data-target=qa2]')).to_contain_text('唐测试')

    assert not errors,errors
    page.close()
    print('PASS desktop four windows, persisted layout, snapping, independent drafts, delayed sends, topology focus, serial mode, tabbed mode and member rename')


if __name__ == '__main__':
    with sync_playwright() as pw:
        browser=pw.chromium.launch(channel='msedge')
        check(browser)
        browser.close()
