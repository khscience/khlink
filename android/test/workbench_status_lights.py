"""Check the actual list indicators, including the color and motion of the running halo."""
from playwright.sync_api import expect, sync_playwright

from workbench_ai_group import DESKTOP, MOBILE
from workbench_list_search import ORIGIN, ROOT, serve
from workbench_thread_chrome import theme_tokens


FIXTURE = """
window.testRequest = async (method,path) => {
  const states = ['running','waiting_for_input','completed'];
  const threads = states.map((status,i)=>({id:status,backend:'codex',title:status,status,updatedAt:Date.now()-1000-i}));
  const members = threads.map(t=>({...t, threadId:t.id, role:t.id}));
  const group = {id:'colors', name:'协作小组', mode:'parallel', members};
  if (path==='/workbench/bootstrap') return {threads, groups:[group], storageScope:'colors-test', workspace:'I:/test'};
  if (path==='/workbench/threads') return {threads};
  if (path==='/workbench/groups') return {groups:[group]};
  if (path.includes('/timeline?')) return {group, members, entries:[]};
  if (path.includes('/events?')) return new Promise(()=>{});
  return {items:[]};
};
"""
HALOS = r"""e => {
  const effect = e.getAnimations()[0];
  effect.pause();
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 1;
  const ctx = canvas.getContext('2d');
  return [0,effect.effect.getTiming().duration/2].map(ms => {
    effect.currentTime = ms;
    const shadow = getComputedStyle(e).boxShadow;
    const color = shadow.match(/^(?:rgba?\([^)]*\)|color\([^)]*\))/)?.[0];
    if (!color) throw Error('没有光圈颜色 '+shadow);
    ctx.fillStyle = 'rgb(from '+color+' r g b / 1)';
    ctx.fillRect(0,0,1,1);
    return {rgb:[...ctx.getImageData(0,0,1,1).data].slice(0,3), shadow};
  });
}"""


def verify(page, skin):
    mobile = skin != 'desktop'
    if mobile:
        native = theme_tokens(skin)
        color = native['--wb-running-dot']
        page.route(ORIGIN+'**', serve)
        page.goto(ORIGIN+'mobile.html')
        page.evaluate('theme => applyWorkbenchTheme(theme)', {'id':skin, 'tokens':native})
    else:
        page.goto((ROOT/'kh-link-desktop/src/index.html').as_uri())
        page.evaluate("KhProfiles.navigate('workbench')")
    page.evaluate('KhWorkbench.reloadIndex()')
    rail = page.locator('.wb-rail')
    if not mobile:
        color = rail.evaluate("e=>getComputedStyle(e).getPropertyValue('--wb-running-dot').trim()")
    run = rail.locator('.wb-thread-row .wb-pulse-dot.running')
    wait = rail.locator('.wb-thread-row .wb-pulse-dot.waiting')
    done = rail.locator('.wb-thread-row .wb-pulse-dot.done')
    rgb = [int(color[i:i+2],16) for i in (1,3,5)]
    expected = 'rgb(%d, %d, %d)' % tuple(rgb)
    assert rgb[0] > rgb[1] > rgb[2], (skin, rgb)
    expect(run).to_be_visible()
    expect(run).to_have_css('background-color',expected)
    expect(wait).to_have_css('background-color','rgb(229, 137, 26)')
    expect(done).to_have_css('background-color','rgb(24, 169, 108)')
    expect(done).to_have_css('animation-name','none')
    samples = run.evaluate(HALOS)
    assert samples[0]['shadow'] != samples[1]['shadow'], samples
    for sample in samples:
        assert max(abs(x-y) for x,y in zip(sample['rgb'],rgb)) <= 1, (skin, rgb, sample)
    page.emulate_media(reduced_motion='reduce')
    expect(run).to_have_css('animation-name','none')
    if mobile:
        rail.locator('[data-action=select-thread][data-id=running]').click()
        if skin == 'minimal':
            indicator = page.locator('#mobile-head-sub .m-sub-dot.is-busy')
        else:
            indicator = page.locator('#mobile-head-dot[data-state=busy]')
        expect(indicator).to_be_visible()
        expect(indicator).to_have_css('background-color',expected)
        expect(indicator).to_have_css('animation-name','none')
        page.evaluate('mobileBack()')
    rail.locator('[data-action=select-group][data-id=colors]').click()
    if skin == 'wechat':
        expect(page.locator('#mobile-head-dot')).to_have_css('background-color',expected)
    page.locator('.wb-team-switch').click()
    halo = page.locator('.wb-topo-node.is-busy .wb-topo-halo')
    expect(halo).to_be_visible()
    assert halo.evaluate("""(e,expected)=>{
      const probe=document.createElement('span');
      probe.style.color='color-mix(in srgb, '+expected+' 60%, transparent)';
      document.body.appendChild(probe);
      const match=getComputedStyle(e).stroke===getComputedStyle(probe).color;
      probe.remove();
      return match;
    }""",expected)
    print(skin, color, 'thread and group status, halo at two phases, reduced motion, waiting and done PASS', flush=True)


if __name__ == '__main__':
    with sync_playwright() as manager:
        browser = manager.chromium.launch(channel='msedge')
        for skin in ('desktop','minimal','codex','wechat'):
            mobile = skin != 'desktop'
            page = browser.new_page(viewport={'width':360 if mobile else 1280,'height':760},
                                    is_mobile=mobile, has_touch=mobile)
            page.add_init_script(FIXTURE + (MOBILE if mobile else DESKTOP))
            verify(page,skin)
            page.close()
        browser.close()
