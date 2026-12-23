"""Exercise the shared collaboration diagram through the desktop and Android event bridges."""
import re
from playwright.sync_api import expect, sync_playwright

from workbench_ai_group import DESKTOP, MOBILE
from workbench_list_search import ORIGIN, ROOT, serve
from workbench_thread_chrome import theme_tokens

FIXTURE = r"""
const members = ['小白','小张','小林'].map((name,i)=>({
  threadId:'m'+i, id:'m'+i, backend:['codex','claude','antigravity'][i],
  name, role:'实现工程师', title:'工作 '+i, status:i===1?'desktop_running':'idle',
  updatedAt: Date.now() - [5*60*1000, 60*1000, 2*3600*1000][i]
}));
const group = {id:'team', name:'共创项目', mode:'teamwork', members};
let seq=0, wake=null;
const events=[], live=new Map();
window.eventForTest=(type, threadId, payload)=>{
  const evt={type,at:Date.now(),seq:++seq,threadId,payload};
  if (type==='group.communication') {
    if (payload.phase==='start') live.set(payload.id,payload); else live.delete(payload.id);
  } else if (type==='thread.status') members.find(m=>m.threadId===threadId).status=payload.status;
  events.push(evt);
  for (const listener of window.desktopListeners || []) listener({payload:evt});
  wake?.();
};
window.testRequest=async(method,path,body)=>{
  if(path.includes('/bootstrap')) return {threads:members, groups:[group],seq, groupMemberNames:true,storageScope:'team-test'};
  if(path.includes('/events?')){
    const after=Number(new URL(path,'https://test.invalid').searchParams.get('since'));
    if(seq<=after) await new Promise(resolve=>{wake=resolve;});
    wake=null;
    return {seq,events:events.filter(e=>e.seq>after)};
  }
  if(path.endsWith('/threads')) return {threads:members};
  if(path.includes('/timeline?')) return {group,members,entries:[],transfers:[...live.values()],transferSeq:seq,transferAt:Date.now()};
  if(path==='/workbench/groups') return {groups:[group]};
  if(path==='/workbench/groups/team' && method==='PATCH') {
    if(body.members) {window.writtenNames=body.members.map(m=>m.name);return {...group,...body};}
    Object.assign(group,body);return group;
  }
  if(path==='/workbench/groups/team/send' && method==='POST') {
    const ids = (body?.targetThreadIds?.length ? body.targetThreadIds : members.map(m=>m.threadId));
    return {ok:true, results:ids.map(threadId=>({ok:true, threadId}))};
  }
  return {items:[]};
};
"""
DESKTOP_EVENTS = DESKTOP.replace('testRequest(args.method,args.route,args.body)', 'testRequest(args.method,args.route,args.body).then(v=>structuredClone(v))').replace('listen:async()=>()=>{}', "listen:async(k,f)=>{const all=window.desktopListeners ||= new Set();if(k==='workbench-event')all.add(f);return ()=>all.delete(f)}")


def signal(page, id_, source, target, phase):
    page.evaluate("v=>eventForTest('group.communication',v.toThreadId,v)", {
        'id': id_, 'groupId': 'team', 'fromThreadId': source, 'toThreadId': target, 'phase': phase,
    })


def verify(browser, skin):
    mobile = skin != 'desktop'
    page = browser.new_page(viewport={'width': 390 if mobile else 1280, 'height': 820},
                            is_mobile=mobile, has_touch=mobile)
    errors = []
    page.on('pageerror', lambda error: errors.append(str(error)))
    # Exercise duplicate Agent identities on one skin while keeping the group roles identical.
    shared_backend = skin == 'minimal'
    fixture = FIXTURE.replace("'codex','claude','antigravity'", "'codex','claude','codex'") if shared_backend else FIXTURE
    name = {'wechat': '客户端协作测试与集成负责成员小林', 'codex': '反重力'}.get(skin, '小林')
    role = '跨平台实现与验证工程师' if skin == 'wechat' else '实现工程师'
    fixture += f"members[2].name='{name}'; members[2].role='{role}';"
    page.add_init_script(fixture + (MOBILE if mobile else DESKTOP_EVENTS))
    if mobile:
        page.route(ORIGIN + '**', serve)
        page.goto(ORIGIN + 'mobile.html')
        page.evaluate('t=>applyWorkbenchTheme(t)', {'id': skin, 'tokens':theme_tokens(skin)})
    else:
        page.goto((ROOT/'kh-link-desktop/src/index.html').as_uri())
        page.evaluate("KhProfiles.navigate('workbench')")
    page.evaluate('KhWorkbench.reloadIndex()')
    group_card = page.locator('.wb-rail [data-action=select-group][data-id=team]')
    if not mobile:
        thread_box = page.locator('.wb-rail [data-action=select-thread]').first.bounding_box()
        unselected_box = group_card.bounding_box()
        assert unselected_box['height'] >= thread_box['height'] * 1.75 and unselected_box['height'] >= 96, (thread_box, unselected_box)
        expect(group_card.locator('.wb-group-member-chip')).to_have_count(3)
    group_card.click()
    if mobile:
        chip = page.locator('.wb-team-switch')
        expect(chip).to_have_attribute('aria-expanded','false')
        expect(chip.locator('.wb-team-switch-mark svg.wb-group-emblem')).to_have_count(1)
        expect(chip.locator('.wb-team-switch-mark svg.wb-group-emblem')).to_have_attribute('aria-hidden','true')
        expect(chip.locator('.wb-team-logos img')).to_have_count(3)
        expect(chip).to_have_accessible_name('并行协作，全部成员，查看协作拓扑并切换成员')
        expect(page.locator('[data-action=stop-group]:visible')).to_have_count(0)
        expect(page.locator('[data-action=set-mode]')).to_have_count(0)
        original = page.evaluate("()=>{window.initialHistory=document.getElementById('wb-body-slot');const t=performance.now();document.querySelector('.wb-team-switch').click();return [performance.now()-t, !!document.querySelector('.wb-topo-node[role=button]')];}")
        assert original[1] and page.evaluate("initialHistory===document.getElementById('wb-body-slot')")
        print(skin,'synchronous topology open',round(original[0],1),'ms',flush=True)
        diagram = page.locator('svg.wb-topo')
        expect(diagram).to_be_visible()
        expect(page.locator('#wb-g-collab')).to_have_css('animation-name','wb-topo-panel-in')
    else:
        expect(page.locator('#wb-g-collab')).to_have_count(0)
        expect(page.locator('#wb-g-head [data-action=toggle-topo]')).to_have_count(0)
        expect(page.locator('#wb-g-head .wb-team-mode-pill')).to_be_visible()
        diagram = group_card.locator('.wb-rail-topo-slot svg.wb-topo')
        expect(diagram).to_be_visible()
        expect(group_card.locator('.wb-rail-topo-wrap')).to_have_css('animation-name','wb-topo-panel-in')
        page.wait_for_function(
            "minH => (document.querySelector('.wb-rail [data-action=select-group]')?.getBoundingClientRect().height || 0) > minH",
            arg=unselected_box['height'] + 100,
        )
        expanded_box = group_card.bounding_box()
        assert expanded_box['height'] > unselected_box['height'] + 100, (unselected_box, expanded_box)
    expect(diagram.locator('[data-id=m0] .wb-topo-card')).to_have_css('animation-name','wb-network-arrive')
    expect(diagram.locator('[data-id=m1] .wb-topo-card')).to_have_css('animation-name','wb-network-arrive')
    expect(diagram.locator('.ask[marker-end]')).to_have_count(3)
    peers = diagram.locator('.peer[marker-start][marker-end]')
    expect(peers).to_have_count(3)
    assert set(peers.evaluate_all("els=>els.map(e=>e.dataset.from+'>'+e.dataset.to)")) == {'m0>m1','m1>m2','m0>m2'}
    pulses = diagram.locator('.wb-topo-pulse')
    expect(pulses).to_have_count(6)
    busy_pulse = diagram.locator('.wb-topo-pulse.is-busy-link')
    expect(busy_pulse).to_have_count(1)
    expect(busy_pulse).to_have_attribute('data-to','m1')
    expect(busy_pulse).to_have_css('animation-name','wb-network-busy-link')
    expect(diagram.locator('.wb-topo-pulse.ask:not(.is-busy-link)').first).to_have_css('animation-name','wb-network-pulse')
    expect(diagram.locator('.wb-topo-pulse.is-peer-bidir').first).to_have_css('animation-name','wb-network-pulse-bidir')
    expect(diagram.locator('.wb-topo-node.is-busy')).to_have_count(1)
    expect(diagram.locator('[data-id=m1] .wb-topo-label')).to_have_text('小张')
    expect(diagram.locator('[data-id=m1] .wb-topo-sub')).to_have_text('实现工程师')
    expect(diagram.locator('[data-id=m1] .wb-topo-age')).to_have_text('')
    expect(diagram.locator('[data-id=m0] .wb-topo-age')).to_have_text('5m')
    expect(diagram.locator('[data-id=m2] .wb-topo-age')).to_have_text('2h')
    for mid in ('m0', 'm2'):
        sub_box = diagram.locator(f'[data-id={mid}] .wb-topo-sub').bounding_box()
        age_box = diagram.locator(f'[data-id={mid}] .wb-topo-age').bounding_box()
        assert sub_box['x'] + sub_box['width'] <= age_box['x'] + 1, (skin, mid, sub_box, age_box)
    expect(diagram.locator('[data-id=m1] .wb-topo-halo')).to_have_css('animation-name','wb-topo-breathe')
    flow = diagram.locator('.wb-topo-flow')
    expect(flow).to_have_count(0)
    signal(page,'user',None,'m0','start')
    expect(flow).to_have_count(1)
    expect(flow).to_have_attribute('data-from','me')
    signal(page,'ab','m0','m2','start')
    signal(page,'ba','m2','m0','start')
    expect(flow).to_have_count(3)
    expect(diagram.locator('.wb-topo-flow.is-reverse')).to_have_attribute('data-from','m2')
    page.evaluate("KhWorkbench.reloadIndex()")
    expect(flow).to_have_count(3)
    page.emulate_media(reduced_motion='reduce')
    expect(flow.first).to_have_css('animation-name','none')
    expect(diagram.locator('[data-id=m1] .wb-topo-halo')).to_have_css('animation-name','none')
    expect(diagram.locator('[data-id=m0] .wb-topo-card')).to_have_css('animation-name','none')
    expect(busy_pulse).to_have_css('animation-name','none')
    page.emulate_media(reduced_motion='no-preference')
    if skin in ('desktop','codex'):
        output = ROOT/'.build/member452'
        output.mkdir(exist_ok=True,parents=True)
        diagram.screenshot(path=output/f'{skin}-team.png',animations='allow')
    signal(page,'user',None,'m0','failed')
    expect(flow).to_have_count(2)
    signal(page,'ab','m0','m2','finish')
    signal(page,'ba','m2','m0','finish')
    expect(flow).to_have_count(0)
    page.evaluate("eventForTest('thread.status','m1',{status:'idle'})")
    expect(diagram.locator('.wb-topo-node.is-busy')).to_have_count(0)
    expect(diagram.locator('[data-id=m1] .wb-topo-age')).to_have_text('<1m')
    expect(diagram.locator('.wb-topo-pulse.is-busy-link')).to_have_count(0)
    diagram.get_by_role('button',name=f'切换到{name}的对话').click()
    if mobile:
        expect(diagram).to_be_hidden()
        route_emblem = page.locator('#wb-composer-bar .m-target-pill.m-route-icon svg.wb-group-emblem')
        expect(route_emblem).to_have_count(1)
        expect(route_emblem).to_have_attribute('aria-hidden','true')
        expect(page.locator('#wb-composer-bar .wb-group-model')).to_be_visible()
    else:
        expect(diagram).to_be_visible()
        expect(diagram.locator('[data-id=m2]')).to_have_class(re.compile(r'is-selected'))
    backend, brand = ('codex', 'Codex') if shared_backend else ('antigravity', '反重力')
    if mobile:
        expect(chip.locator('.wb-team-logos img')).to_have_attribute('src', f'brand/agent_{backend}.png')
        identity = ' · '.join(dict.fromkeys([name, role, brand]))
        expect(chip).to_have_accessible_name(f'并行协作，{identity}，查看协作拓扑并切换成员')
        expect(chip.locator('.wb-team-identity strong')).to_have_text(name)
        expect(chip.locator('.wb-team-role')).to_have_text(role)
        page.set_viewport_size({'width':320, 'height':820})
        bounds = chip.bounding_box()
        logo = chip.locator('.wb-team-logos').bounding_box()
        for field in ('.wb-team-identity strong', '.wb-team-role'):
            rect = chip.locator(field).bounding_box()
            assert rect['width'] >= 18 and rect['height'] > 8, (skin, field, rect)
            assert rect['x'] >= logo['x'] + logo['width'] - 1
            assert rect['x'] + rect['width'] <= bounds['x'] + bounds['width']
            assert rect['y'] + rect['height'] <= bounds['y'] + bounds['height'] + 1
        page.set_viewport_size({'width':390, 'height':820})
        expect(page.locator('#wb-g-composer textarea')).to_be_visible()
    else:
        expect(page.locator('#wb-g-head .wb-team-mode-pill')).to_contain_text('并行协作')
        member=page.locator('.wb-member-window[data-source-thread=m2]')
        expect(member.locator('[data-pane-drag] img')).to_have_attribute('src', f'brand/agent_{backend}.png')
        expect(member.locator('[data-pane-drag] strong')).to_have_text(name)
        expect(member.locator('.wb-window-role')).to_have_text(role)
        expect(member.locator('.wb-pane-input')).to_be_focused()
        # Switching member windows directly must move the topology blue selection ring,
        # and selecting a running node must keep the blue border distinct from amber busy signals.
        accent = page.evaluate("""() => {
          const probe = document.createElement('span');
          probe.style.color = 'var(--accent, #2563eb)';
          document.querySelector('.wb').appendChild(probe);
          const color = getComputedStyle(probe).color;
          probe.remove();
          return color;
        }""")
        expect(diagram.locator('[data-id=m2] .wb-topo-tile')).to_have_css('stroke', accent)
        page.locator('.wb-member-window[data-source-thread=m1] .wb-pane-input').click()
        expect(diagram.locator('[data-id=m1]')).to_have_class(re.compile(r'is-selected'))
        expect(diagram.locator('[data-id=m2]')).not_to_have_class(re.compile(r'is-selected'))
        page.evaluate("eventForTest('thread.status','m1',{status:'running'})")
        expect(diagram.locator('[data-id=m1]')).to_have_class(re.compile(r'is-busy'))
        expect(diagram.locator('[data-id=m1] .wb-topo-tile')).to_have_css('animation-name','none')
        expect(diagram.locator('[data-id=m1] .wb-topo-tile')).to_have_css('stroke', accent)
        expect(diagram.locator('[data-id=m1] .wb-topo-halo')).to_have_css('animation-name','wb-topo-breathe')
        page.evaluate("eventForTest('thread.status','m1',{status:'idle'})")
        diagram.get_by_role('button',name=f'切换到{name}的对话').click()
        expect(diagram.locator('[data-id=m2]')).to_have_class(re.compile(r'is-selected'))
        # Dispatching a task from the member chat box launches an orange orb to that member's topology box and hits on arrival.
        page.wait_for_timeout(420)
        member.locator('.wb-pane-input').fill('请核对接口字段')
        member.locator('[data-action=send-pane]').click()
        orb = page.locator('#wb-orb-layer .wb-deploy-orb[data-orb-target=m2]')
        expect(orb).to_have_count(1)
        page.wait_for_timeout(240)
        page.screenshot(path=ROOT/'.build/member452/desktop-rail-topo-orb.png', animations='allow')
        expect(diagram.locator('[data-id=m2].is-deploy-hit')).to_have_count(1, timeout=2500)
        expect(orb).to_have_count(0, timeout=2500)
    expect(page.locator('#mobile-group-layout [data-mode=split]' if mobile else '#wb-g-head [data-mode=split]')).to_have_attribute('aria-pressed','true')
    page.evaluate('KhWorkbench.openMemberEditor()')
    fields = page.locator('.wb-ge-member-name')
    expect(fields).to_have_count(3)
    fields.nth(1).fill(' 小白 ')
    form = page.locator('#wb-form-group')
    form.get_by_role('button', name='保存修改').click()
    assert fields.nth(1).evaluate('e=>!e.validity.valid')
    assert not page.evaluate("Boolean(window.writtenNames)")
    fields.nth(1).fill('小周')
    form.get_by_role('button',name='保存修改').click()
    page.wait_for_function("window.writtenNames?.[1]==='小周'")
    if not mobile:
        # Clicking a single thread smoothly collapses the group card with a visible closing animation + ghost snapshot.
        page.locator('.wb-rail [data-action=select-thread]').first.click()
        expect(group_card).to_have_class(re.compile(r'is-topo-closing'))
        expect(group_card.locator('svg.is-collapsing-ghost')).to_have_count(1)
        expect(group_card).not_to_have_class(re.compile(r'is-topo-closing'), timeout=1500)
        page.wait_for_function(
            "maxH => (document.querySelector('.wb-rail [data-action=select-group]')?.getBoundingClientRect().height || 999) <= maxH",
            arg=unselected_box['height'] + 6,
        )
        # Re-clicking the group card smoothly expands it again.
        group_card.click()
        expect(group_card).to_have_class(re.compile(r'is-topo-open'))
        expect(group_card.locator('.wb-rail-topo-slot svg.wb-topo')).to_be_visible()
    assert not errors, errors
    print(skin, 'PASS names, complete mesh, two-way traffic, running/idle and reduced motion',flush=True)
    page.close()


if __name__ == '__main__':
    with sync_playwright() as manager:
        browser = manager.chromium.launch(channel='msedge')
        for skin in ('desktop','minimal','codex','wechat'):
            verify(browser,skin)
        browser.close()
