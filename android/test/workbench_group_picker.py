"""Exercise the shared existing-conversation picker from the desktop and Android entry points."""
from playwright.sync_api import expect, sync_playwright

from workbench_ai_group import DESKTOP, MOBILE
from workbench_list_search import ORIGIN, ROOT, serve


FIXTURE = """
const threads = Array.from({length:145}, (_,i) => ({
  id:'t'+i, backend:['codex','claude','antigravity'][i%3], status:'idle',
  title:'项目记录 '+i, cwd:'I:/qa/日常', updatedAt:1800000000000-i*1000,
}));
Object.assign(threads[123], {title:'发布清单 HTML', cwd:'I:/qa/网站'});
Object.assign(threads[136], {title:'发布清单 HTML', cwd:'I:/qa/客户端'});
threads[60].title = threads[63].title = '同项目重复标题';
let saved;
let groupSeq = 0;
let newRoleSeq = 0;
window.writes = [];
window.newMemberCalls = [];
window.testRequest = async (method, route, body) => {
  if (method==='GET' && route==='/workbench/bootstrap') {
    window.didBootstrap = true;
    return {
      threads,
      groups:saved?[saved]:[],
      backends:[
        {id:'codex', name:'Codex', installed:true},
        {id:'claude', name:'Claude Code', installed:true},
        {id:'antigravity', name:'反重力', installed:true},
      ],
      storageScope:'picker-test',
      workspace:'I:/qa',
    };
  }
  if (method==='GET' && route==='/workbench/groups') return {groups:saved?[saved]:[]};
  if (method==='POST' && route==='/workbench/groups') {
    writes.push(structuredClone(body));
    groupSeq += 1;
    saved = {id: groupSeq === 1 ? 'qa-group' : ('qa-group-' + groupSeq), ...body, members: structuredClone(body.members || [])};
    return structuredClone(saved);
  }
  if (method==='PATCH' && route.startsWith('/workbench/groups/')) {
    writes.push(structuredClone(body));
    saved = {...saved, ...body};
    return structuredClone(saved);
  }
  if (method==='POST' && /^\/workbench\/groups\/[^/]+\/members\/new$/.test(route)) {
    newMemberCalls.push({route, body: structuredClone(body)});
    newRoleSeq += 1;
    const tid = 'new-t-' + newRoleSeq;
    const mem = {
      threadId: tid,
      backend: body.backend || 'codex',
      name: body.name,
      role: body.role || '协作成员',
      roleNote: body.roleNote || '',
      cwd: body.cwd || '',
      driverMode: body.driverMode || 'auto',
      title: body.name || body.role || '新建角色',
      status: 'idle',
    };
    threads.unshift({id: tid, backend: mem.backend, status: 'idle', title: mem.title, cwd: mem.cwd || 'I:/qa', updatedAt: Date.now()});
    saved = {...saved, members: [...(saved?.members || []), mem]};
    return {ok: true, threadId: tid, member: mem, group: structuredClone(saved)};
  }
  if (route.includes('/timeline?')) return {group:saved, members:saved.members, entries:[]};
  if (route.includes('/events?')) return new Promise(()=>{});
  return {items:[]};
};
window.removeFromIndex = id => threads.splice(threads.findIndex(t=>t.id===id), 1);
"""


def open_form(page, skin):
    if skin == 'desktop':
        page.goto((ROOT/'kh-link-desktop/src/index.html').as_uri())
        page.evaluate("KhProfiles.navigate('workbench')")
        page.wait_for_function("window.didBootstrap")
        page.evaluate("KhWorkbench.reloadIndex()")
        page.locator('.wb-rail [data-action=open-new-group]').click()
    else:
        page.goto(ORIGIN+'mobile.html')
        page.evaluate('id=>applyWorkbenchTheme({id,tokens:{}})', skin)
        assert page.evaluate("KhMobileWorkbench.openListAction('open-new-group')")
    page.wait_for_function("window.didBootstrap")
    return page.locator('#wb-form-group')


def verify(page, skin):
    form = open_form(page, skin)
    name = form.locator('#wb-ge-name')
    search = form.locator('#wb-ge-search')
    results = form.locator('.wb-ge-result')
    selected = form.locator('.wb-ge-member')

    def candidate(tid):
        return results.filter(has=page.locator(f'.wb-ge-chk[value="{tid}"]'))

    def member(tid):
        return form.locator(f'.wb-ge-member[data-tid="{tid}"]')

    def set_backend(backend):
        form.locator(f'.wb-ge-filter[data-backend="{backend}"]').click()

    name.fill('发布复核小组')
    count = results.count()
    assert 0 < count < 123, count
    form.locator('[data-action=group-more]').click()
    expect(results.nth(count)).to_be_attached()
    search.fill('同项目重复')
    expect(results).to_have_count(2)
    for tid in ('t60','t63'):
        expect(candidate(tid)).to_contain_text(tid)

    # Both threads are beyond the old 40-row cap and have the same title.
    search.fill('ＨＴＭＬ 发布')
    expect(results).to_have_count(2)
    expect(candidate('t123')).to_contain_text('网站')
    expect(candidate('t136')).to_contain_text('客户端')
    set_backend('claude')
    expect(results).to_have_count(1)
    candidate('t136').click()
    expect(member('t136')).to_be_visible()
    member('t136').locator('.wb-ge-note').fill('对照发版记录')
    member('t136').locator('.wb-ge-presets summary').click()
    member('t136').locator('[data-action=group-set-role][data-role="测试员"]').click()
    expect(member('t136').locator('.wb-ge-role')).to_have_value('测试员')
    set_backend('codex')
    candidate('t123').click()
    member('t123').locator('.wb-ge-role').fill('界面复核')
    member('t123').locator('.wb-ge-note').fill('核对界面')
    search.fill('没有这条对话')
    expect(results).to_have_count(0)
    search.press('Enter')
    expect(form).to_be_visible()
    assert page.evaluate('writes.length') == 0
    page.evaluate('KhWorkbench.reload()')
    expect(name).to_have_value('发布复核小组')
    expect(search).to_have_value('没有这条对话')
    expect(selected).to_have_count(2)
    expect(member('t136').locator('.wb-ge-note')).to_have_value('对照发版记录')
    expect(member('t123').locator('.wb-ge-role')).to_have_value('界面复核')
    set_backend('')
    search.fill('项目记录 5')
    candidate('t5').click()
    expect(selected).to_have_count(3)
    member('t5').locator('.wb-ge-remove').click()
    expect(selected).to_have_count(2)
    search.fill('空结果依然可以保存')
    form.get_by_role('button',name='创建群组').click()
    expect(form).to_have_count(0)
    page.wait_for_function("KhWorkbench.getContext().group?.id==='qa-group'")
    members = page.evaluate('writes[0].members')
    assert [(m['threadId'], m['backend'], m['role'], m['roleNote']) for m in members] == [
        ('t136', 'claude', '测试员', '对照发版记录'), ('t123', 'codex', '界面复核', '核对界面')
    ], members
    # An older group can contain a member missing from the present computer index.
    page.evaluate("async()=>{removeFromIndex('t136');await KhWorkbench.reload()}")
    page.evaluate('KhWorkbench.openMemberEditor()')
    expect(selected).to_have_count(2)
    expect(member('t136').locator('.wb-ge-role')).to_have_value('测试员')
    search.fill('发布清单')
    expect(results).to_have_count(1)
    expect(candidate('t123').locator('.wb-ge-chk')).to_be_checked()
    form.get_by_role('button',name='保存修改').click()
    expect(form).to_have_count(0)
    assert page.evaluate('writes[1].members') == members
    print(skin, '145 conversations, paging, title search, agent filters, duplicate titles, roles and missing member PASS',flush=True)


def verify_mixed_and_new_roles(page, skin):
    form = open_form(page, skin)
    results = form.locator('.wb-ge-result')

    def candidate(tid):
        return results.filter(has=page.locator(f'.wb-ge-chk[value="{tid}"]'))

    form.locator('#wb-ge-name').fill('混合协作战队')
    form.locator('#wb-ge-goal').fill('已有对话加新建角色一起并行推进')
    form.locator('#wb-ge-search').fill('项目记录 1')
    candidate('t1').click()
    expect(form.locator('.wb-ge-member')).to_have_count(1)

    # Add 3 new roles via the primary button + quick-role buttons, then remove 1.
    form.locator('.wb-ge-add-role-btn').click()
    new_cards = form.locator('.wb-ge-new-role')
    expect(new_cards).to_have_count(1)
    # Auto-name updates when switching backend before manual edit.
    first_auto_name = new_cards.nth(0).locator('.wb-ge-new-name').input_value()
    new_cards.nth(0).locator('.wb-ge-new-backend').select_option('antigravity')
    switched_auto_name = new_cards.nth(0).locator('.wb-ge-new-name').input_value()
    assert switched_auto_name != first_auto_name, (first_auto_name, switched_auto_name)

    form.locator('.wb-ge-quick-role[data-role="架构师"]').click()
    form.locator('.wb-ge-quick-role[data-role="测试员"]').click()
    expect(new_cards).to_have_count(3)
    expect(form.locator('.wb-modal-foot [type="submit"]')).to_have_text('创建群组并新建 3 个角色')

    # Customize the first two new roles and remove the third.
    new_cards.nth(0).locator('.wb-ge-new-name').fill('小架构')
    new_cards.nth(0).locator('.wb-ge-new-role-input').fill('架构师')
    new_cards.nth(0).locator('.wb-ge-new-note').fill('负责接口与边界设计')
    new_cards.nth(0).locator('.wb-ge-new-adv summary').click()
    new_cards.nth(0).locator('.wb-ge-new-cwd').fill('I:/qa/arch')
    new_cards.nth(0).locator('.wb-ge-new-driver').select_option('background')
    new_cards.nth(0).locator('.wb-ge-new-text').fill('请先梳理架构边界')

    new_cards.nth(1).locator('.wb-ge-new-backend').select_option('claude')
    new_cards.nth(1).locator('.wb-ge-new-name').fill('小测试')
    new_cards.nth(1).locator('.wb-ge-new-role-input').fill('测试员')
    new_cards.nth(1).locator('.wb-ge-new-note').fill('负责端到端回归')

    new_cards.nth(2).locator('[data-action=group-remove-new-role]').click()
    expect(new_cards).to_have_count(2)
    expect(form.locator('.wb-modal-foot [type="submit"]')).to_have_text('创建群组并新建 2 个角色')

    # Duplicate-name validation blocks collision between existing member and new role.
    existing_name = form.locator('.wb-ge-member[data-tid="t1"] .wb-ge-member-name').input_value()
    new_cards.nth(1).locator('.wb-ge-new-name').fill(existing_name)
    form.locator('.wb-modal-foot [type="submit"]').click()
    expect(form).to_be_visible()
    assert page.evaluate('newMemberCalls.length') == 0
    new_cards.nth(1).locator('.wb-ge-new-name').fill('小测试')

    # Switch to supervisor mode and choose one of the newly created roles as supervisor.
    form.locator('#wb-ge-mode').select_option('supervisor')
    sup_select = form.locator('#wb-ge-supervisor')
    expect(sup_select).to_be_visible()
    new_sup_val = new_cards.nth(0).get_attribute('data-new-id')
    sup_select.select_option(new_sup_val)

    if skin == 'desktop':
        shot_dir = ROOT / '.build' / 'member452'
        shot_dir.mkdir(parents=True, exist_ok=True)
        form.evaluate('el => { el.scrollTop = 0; }')
        page.screenshot(path=str(shot_dir / 'desktop-manual-group-editor-top.png'))

    writes_before = page.evaluate('writes.length')
    form.locator('.wb-modal-foot [type="submit"]').click()
    expect(form).to_have_count(0)
    page.wait_for_function("KhWorkbench.getContext().group?.id==='qa-group'")
    calls = page.evaluate('newMemberCalls')
    assert len(calls) == 2, calls
    assert [(c['body']['backend'], c['body']['name'], c['body']['role'], c['body']['roleNote']) for c in calls] == [
        ('antigravity', '小架构', '架构师', '负责接口与边界设计'),
        ('claude', '小测试', '测试员', '负责端到端回归'),
    ], calls
    assert calls[0]['body']['cwd'] == 'I:/qa/arch' and calls[0]['body']['driverMode'] == 'background' and calls[0]['body']['text'] == '请先梳理架构边界', calls[0]
    post_writes = page.evaluate(f'writes.slice({writes_before})')
    assert post_writes[0]['mode'] == 'supervisor' and len(post_writes[0]['members']) == 1, post_writes
    assert post_writes[-1].get('supervisorId') == 'new-t-1', post_writes
    print(skin, 'manual group multi-select + inline new roles + new-role supervisor PASS', flush=True)


if __name__ == '__main__':
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch(channel='msedge')
        for skin, width in [('desktop',1280), ('codex',310), ('minimal',360), ('wechat',360)]:
            mobile = skin != 'desktop'
            page = browser.new_page(viewport={'width':width, 'height':710}, is_mobile=mobile, has_touch=mobile)
            if mobile:
                page.route(ORIGIN+'**', serve)
            page.add_init_script(FIXTURE + (MOBILE if mobile else DESKTOP))
            verify(page, skin)
            verify_mixed_and_new_roles(page, skin)
            page.close()
        browser.close()
