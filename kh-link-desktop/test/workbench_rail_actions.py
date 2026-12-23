"""Exercise the desktop workbench list through its DOM and simulated connector."""
from pathlib import Path
import sys

from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / 'android/test'))
from workbench_ai_group import DESKTOP

FIXTURE = """
window.owner = 'desktop-1';
window.khWorkbenchOwner = () => window.owner;
const thread = {id:'thread:1', backend:'codex', title:'原会话', updatedAt:3};
const groups = ['A','B','C','D'].map((id,i)=>({id,name:'测试群 '+id,updatedAt:20-i,members:[{threadId:thread.id,backend:'codex'}]}));
const live = () => groups.filter(g=>!g.archived);
window.calls = [];
window.testRequest = async(method,path,body) => {
  if(path==='/workbench/bootstrap') return {storageScope:owner,groupListActions:true,threads:thread.archived?[]:[thread],groups:live()};
  if(path==='/workbench/groups') return {groups:live()};
  if(path==='/workbench/groups?archived=1') return {groups};
  if(method==='PATCH' && path.startsWith('/workbench/groups/')){
    const g=groups.find(g=>g.id===path.split('/').pop());
    if(window.failGroup) return {...g};
    calls.push({path,body}); Object.assign(g,body); return {...g};
  }
  if(path==='/workbench/command'){
    calls.push({path,body});
    if (body.threadId!==thread.id) throw Error('错误的成员');
    if(body.action==='thread.rename') {if(!body.args.name) throw Error('缺名称');thread.title=body.args.name;return {renamed:true};}
    if(body.action==='thread.pin') {thread.pinned=body.args.pinned;return {pinned:thread.pinned};}
    if(body.action==='thread.archive') {thread.archived=body.args.archived;return {};}
    throw Error('错误的动作');
  }
  if(path.startsWith('/workbench/events')) return new Promise(()=>{});
  return {items:[],hasMore:false};
};
"""
def check(browser):
    page = browser.new_page(viewport={'width':1280, 'height':860})
    page.add_init_script(FIXTURE + DESKTOP)
    page.goto((ROOT/'kh-link-desktop/src/index.html').as_uri())
    page.evaluate("KhProfiles.navigate('workbench')")
    page.evaluate("KhWorkbench.reloadIndex()")
    rail = page.locator('#wb-rail-scroll')
    group = lambda id: rail.locator('[data-rail-key="group:'+id+'"]')
    def ids(): return rail.locator('[data-rail-key]').evaluate_all("rows=>rows.map(row=>row.dataset.id)")
    page.locator('[data-filter=groups]').click()
    expect(group('D')).to_be_visible()
    group('D').drag_to(group('A'),target_position={'x':12,'y':5})
    assert ids() == ['D','A','B','C'], ids()
    page.evaluate('KhWorkbench.reloadIndex()')
    assert ids() == ['D','A','B','C'], ids()
    page.reload()
    page.evaluate("KhProfiles.navigate('workbench');KhWorkbench.reloadIndex()")
    expect(group('D')).to_be_visible()
    assert ids() == ['D','A','B','C'], ids()
    page.evaluate("owner='desktop-2';KhWorkbench.reloadIndex()")
    page.locator('[data-filter=groups]').click()
    assert ids() == ['A','B','C','D'], ids()
    page.evaluate("owner='desktop-1';KhWorkbench.reloadIndex()")
    assert ids() == ['D','A','B','C'], ids()
    expect(rail.locator('.wb-row-more-btn')).to_have_count(0)
    group('A').click(button='right')
    page.get_by_role('button',name='重命名',exact=True).click()
    page.locator('#wb-rename-value').fill('筛选对象 A')
    page.locator('#wb-rename-value').press('Enter')
    expect(group('A')).to_contain_text('筛选对象 A')
    page.evaluate("KhWorkbench.railAction('group:C','rename')")
    page.locator('#wb-rename-value').fill('筛选对象 C')
    page.get_by_role('button',name='保存',exact=True).click()
    expect(group('C')).to_contain_text('筛选对象 C')
    page.locator('#wb-search').fill('筛选对象')
    group('C').drag_to(group('A'),target_position={'x':12,'y':5})
    page.locator('#wb-search').fill('')
    assert ids() == ['D','C','B','A'], ids()
    page.evaluate("KhWorkbench.railAction('group:A','pin')")
    expect(group('A')).to_have_attribute('data-pinned','true')
    assert ids()[0]=='A'
    assert not page.evaluate("KhWorkbench.moveRailRow('group:B','group:A',false)")
    page.evaluate("window.failGroup=true;KhWorkbench.railAction('group:A','pin')")
    expect(group('A')).to_have_attribute('data-pinned','true')
    page.evaluate("window.failGroup=false;void KhWorkbench.railAction('group:A','archive')")
    page.get_by_role('button',name='归档',exact=True).click()
    expect(group('A')).to_have_count(0)
    assert not page.evaluate("calls.some(c=>c.path==='/workbench/command')")
    rail.locator('[data-action=archived-groups]').click()
    page.get_by_role('button',name='筛选对象 A',exact=True).click()
    expect(group('A')).to_be_visible()
    page.locator('[data-filter=all]').click()
    row=rail.locator('[data-rail-key="thread:thread:1"]')
    expect(row.locator('.wb-row-more-btn')).to_have_count(0)
    row.click(button='right')
    page.get_by_role('button',name='重命名',exact=True).click()
    page.locator('#wb-rename-value').fill('新会话')
    page.locator('#wb-rename-value').press('Enter')
    expect(row).to_contain_text('新会话')
    page.evaluate("KhWorkbench.railAction('thread:thread:1','pin')")
    expect(row).to_have_attribute('data-pinned','true')
    page.evaluate("void KhWorkbench.railAction('thread:thread:1','archive')")
    page.get_by_role('button',name='归档',exact=True).click()
    expect(row).to_have_count(0)
    expect(group('A')).to_be_visible()
    page.close()

if __name__ == '__main__':
    with sync_playwright() as p:
        browser=p.chromium.launch(channel='msedge')
        check(browser)
        browser.close()
        print('PASS desktop real drag/drop, scoped order, filtered reorder, rename, pin, archive, restore and member isolation')

