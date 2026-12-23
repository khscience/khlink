"""Desktop Codex model popover: one-click route check and reroute notices."""
from pathlib import Path
import sys

from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / 'android/test'))
from workbench_ai_group import DESKTOP

SHOTS = ROOT / 'releases/screenshots-model-route'

FIXTURE = """
window.khWorkbenchOwner = () => 'desktop-1';
const thread = {id:'codex:1', backend:'codex', title:'说说秋天', updatedAt:3};
const efforts = [{id:'low',label:'低'},{id:'medium',label:'中'},{id:'high',label:'高'}];
window.calls = [];
window.routeVerdict = 'ok';
window.testRequest = async(method,path,body) => {
  if(path==='/workbench/bootstrap') return {storageScope:'desktop-1',threads:[thread],groups:[]};
  if(path==='/workbench/groups') return {groups:[]};
  if(path.endsWith('/settings')) return {supported:true,current:{model:'default',effectiveModel:'gpt-6.3-astra',effort:'medium'},
    models:[{id:'gpt-6.3-astra',label:'gpt-6.3-astra',efforts},{id:'gpt-6.2-sol',label:'gpt-6.2-sol',efforts}]};
  if(path==='/workbench/command'){
    calls.push(body);
    if(body.action==='codex.route.read') return {ok:true,result:{lastCheck:null,running:false,notices:[]}};
    if(body.action==='codex.route.check'){
      await new Promise(r=>setTimeout(r,300));
      const served = routeVerdict==='ok' ? body.args.model : 'gpt-6.2-sol';
      return {ok:true,result:{requested:body.args.model,effort:body.args.effort,served:[served],servedModel:served,verdict:routeVerdict,checkedAt:Date.now(),durationMs:300}};
    }
    return {ok:true,result:{}};
  }
  if(path.includes('/items')) return {items:[
    {id:'u1',type:'userMessage',text:'用一句话说说秋天',createdAt:Date.now()-60000},
    {id:'r1',type:'modelReroute',text:'本轮由 gpt-6.3-astra 改为 gpt-6.2-sol 回答（涉及高风险网络安全内容）',status:'completed',fromModel:'gpt-6.3-astra',toModel:'gpt-6.2-sol',routeKind:'rerouted',createdAt:Date.now()-50000},
    {id:'a1',type:'agentMessage',text:'秋天是一封慢慢写完的信。',createdAt:Date.now()-40000}],hasMore:false};
  if(path.startsWith('/workbench/events')) return new Promise(()=>{});
  return {items:[],hasMore:false};
};
"""


def check(browser):
    page = browser.new_page(viewport={'width': 1280, 'height': 860})
    page.add_init_script(FIXTURE + DESKTOP)
    page.goto((ROOT / 'kh-link-desktop/src/index.html').as_uri())
    page.evaluate("KhProfiles.navigate('workbench')")
    page.evaluate("KhWorkbench.reloadIndex()")
    page.evaluate("KhWorkbench.selectThread('codex:1')")
    expect(page.locator('.wb-model-reroute')).to_contain_text('本轮由 gpt-6.3-astra 改为 gpt-6.2-sol 回答')
    page.locator('[data-action="toggle-cpop"][data-pop="model"]').click()
    route = page.locator('.wb-cpop-route')
    expect(route).to_contain_text('实际模型')
    expect(route).to_contain_text('发一条只读的小请求')
    expect(route.locator('[data-action="check-model-route"]')).to_have_text('路由检测')
    page.wait_for_function("calls.some(c=>c.action==='codex.route.read')")
    route.locator('[data-action="check-model-route"]').click()
    expect(route).to_contain_text('正在检测')
    expect(route.locator('.wb-cpop-route-text.is-ok')).to_contain_text('正常 · 请求 gpt-6.3-astra → 实际 gpt-6.3-astra')
    sent = page.evaluate("calls.find(c=>c.action==='codex.route.check')")
    assert sent['args']['model'] == 'gpt-6.3-astra' and sent['args']['effort'] == 'medium', sent
    expect(page.locator('.wb-cpop')).to_be_visible()
    page.screenshot(path=str(SHOTS / 'desktop-ok.png'))
    page.evaluate("routeVerdict='rerouted'")
    route.locator('[data-action="check-model-route"]').click()
    expect(route.locator('.wb-cpop-route-text.is-warn')).to_contain_text('被改道 · 请求 gpt-6.3-astra → 实际 gpt-6.2-sol')
    page.screenshot(path=str(SHOTS / 'desktop-rerouted.png'))
    page.close()


if __name__ == '__main__':
    SHOTS.mkdir(parents=True, exist_ok=True)
    with sync_playwright() as p:
        browser = p.chromium.launch(channel='msedge')
        check(browser)
        browser.close()
        print('PASS desktop model route check button, result line, reroute warning and reroute history row')
