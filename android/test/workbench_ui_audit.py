"""Regress phone layouts and select focus using the actual shared workbench assets."""
from pathlib import Path
from playwright.sync_api import expect, sync_playwright

from workbench_list_search import ORIGIN, serve

FIXTURE = """
const backends = ['codex','claude','antigravity','dsh','hermes','pi'];
const threads = backends.map((backend,i)=>({id:'t'+i,backend,status:'idle',title:'对话 '+i,updatedAt:100-i}));
const group = {id:'qa', name:'界面检查', mode:'teamwork', members:[
  {threadId:'t0',backend:'codex',role:'实现'}, {threadId:'t1',backend:'claude',role:'复核'}]};
window.KhAndroid = {send(id,method,path,raw) {
  if(path.includes('/events?')) return;
  let value = {};
  if(path==='/workbench/bootstrap') value={threads,groups:[group],seq:1,storageScope:'ui-audit',workspace:'I:/qa'};
  else if(path==='/workbench/groups') value={groups:[group]};
  else if(path.includes('/timeline?')) value={group,members:group.members,entries:[]};
  else if(path.includes('/options')) value={supported:true,models:[
    {id:'gpt-6.2-astra',label:'GPT-6.2-Astra',efforts:[{id:'high',label:'高'}]}],permissionModes:[]};
  else if(method==='PATCH' && path==='/workbench/groups/qa') value=Object.assign(group,JSON.parse(raw));
  queueMicrotask(()=>acceptWorkbench(id,true,JSON.stringify({value})));
}};
"""


def assert_fully_visible(item, container):
    a, b = item.bounding_box(), container.bounding_box()
    assert a and b and a['x'] >= b['x'] - 1 and a['x'] + a['width'] <= b['x'] + b['width'] + 1, (a, b)


def verify(page, skin):
    page.goto(ORIGIN + 'mobile.html')
    page.evaluate('(skin)=>applyWorkbenchTheme({id:skin,tokens:{}})', skin)
    page.locator('[data-action=select-group][data-id=qa]').first.click()
    # The group mode panel must remain usable in a narrow phone viewport.
    page.evaluate("document.querySelector('[data-action=toggle-topo]').click()")
    modes = page.locator('.wb-modes')
    expect(modes).to_be_visible()
    active = modes.locator('[aria-selected=true]')
    expect(active).to_have_attribute('data-mode', 'teamwork')
    page.wait_for_function("""()=>{const p=document.querySelector('.wb-modes'),a=p?.querySelector('[aria-selected=true]');
      if(!a)return false;const x=p.getBoundingClientRect(),y=a.getBoundingClientRect();return y.left>=x.left-1 && y.right<=x.right+1}
    """)
    assert_fully_visible(active, modes)
    assert modes.evaluate("e=>e.scrollWidth>e.clientWidth")
    bounds = modes.locator('button').evaluate_all("els=>els.map(e=>{const r=e.getBoundingClientRect();return [r.left,r.right]})")
    assert all(a[1] <= b[0]+0.5 for a,b in zip(bounds,bounds[1:])), bounds
    modes.evaluate('e=>e.scrollLeft=0')
    page.evaluate('KhWorkbench.reload()')
    page.wait_for_timeout(150)
    assert modes.evaluate('e=>e.scrollLeft') == 0
    modes.locator('[data-mode=supervisor]').click()
    expect(modes.locator('[aria-selected=true]')).to_have_attribute('data-mode','supervisor')
    assert_fully_visible(modes.locator('[aria-selected=true]'), modes)

    page.evaluate('mobileBack()')
    assert page.evaluate("KhMobileWorkbench.openListAction('open-new-group')")
    form = page.locator('#wb-form-group')
    close = form.locator('.wb-modal-head .wb-icon-btn').bounding_box()
    assert close['width'] >= 44 and close['height'] >= 44, close
    filters = form.locator('.wb-ge-filters')
    expect(filters.locator('button')).to_have_count(7)
    assert filters.evaluate('e=>e.scrollWidth>e.clientWidth')
    y = filters.locator('button').evaluate_all('els=>els.map(e=>Math.round(e.getBoundingClientRect().top))')
    assert len(set(y)) == 1, y
    filters.locator('[data-backend=pi]').click()
    expect(filters.locator('[aria-pressed=true]')).to_have_attribute('data-backend','pi')
    expect(form.locator('.wb-ge-result')).to_have_count(1)
    expect(form.locator('#wb-ge-name')).to_have_attribute('placeholder','例如：项目开发协作')
    page.evaluate('mobileBack()')

    assert page.evaluate("KhMobileWorkbench.openListAction('open-new-task')")
    form = page.locator('#wb-form-new-task')
    field = form.locator('#wb-nt-prompt')
    model = form.locator('#wb-nt-model')
    expect(model.locator('option')).to_have_count(2)
    field.focus()
    model.click()
    page.locator('#mobile-sheet-root [data-choice="1"]').click()
    expect(model).to_have_value('gpt-6.2-astra')
    expect(model).to_be_focused()
    assert model.evaluate("""e=>{const c=document.createElement('canvas').getContext('2d'),s=getComputedStyle(e);
      c.font=`${s.fontWeight} ${s.fontSize} ${s.fontFamily}`;
      return c.measureText(e.selectedOptions[0].text).width+parseFloat(s.paddingLeft)+parseFloat(s.paddingRight)+18<=e.clientWidth}
    """)
    # When the IME shortens the viewport, the footer must not cover the text area.
    field.focus()
    form.evaluate('e=>e.closest(".wb-modal").scrollTop=0')
    page.set_viewport_size({'width':page.viewport_size['width'],'height':420})
    foot = form.locator('.wb-modal-foot')
    assert foot.evaluate('e=>getComputedStyle(e).position') == 'static'
    page.wait_for_function("""()=>{const e=document.querySelector('#wb-nt-prompt'),m=e.closest('.wb-modal');
      return e.getBoundingClientRect().bottom<=Math.min(m.getBoundingClientRect().bottom,window.innerHeight)-10}
    """)
    a, b = field.bounding_box(), foot.bounding_box()
    assert a['y'] + a['height'] <= b['y'] + 1, (a, b)
    page.evaluate('mobileBack()')
    print(skin, 'mode scrolling, agent filters, model label, focus and short viewport PASS', flush=True)


if __name__ == '__main__':
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch(channel='msedge')
        for skin, width in [('codex', 304), ('minimal', 360), ('wechat', 360)]:
            page = browser.new_page(viewport={'width':width,'height':710}, is_mobile=True, has_touch=True)
            page.set_default_timeout(10000)
            page.route(ORIGIN+'**', serve)
            page.add_init_script(FIXTURE)
            verify(page, skin)
            page.close()
        browser.close()
