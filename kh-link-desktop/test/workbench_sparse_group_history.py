"""Long runs of folded operations must not hide earlier conversation."""
from pathlib import Path
import sys
from playwright.sync_api import expect, sync_playwright

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / 'android/test'))
from workbench_group_history import FIXTURE
from workbench_latest_anchor import enter, split_view

SPARSE = FIXTURE + r"""
const originalRequest=window.testRequest;
window.testRequest=async(method,path,body)=>{
  const result=await originalRequest(method,path,body);
  if(method==='GET' && path.includes('/timeline?') && new URL(path,'http://test').searchParams.has('before')){
    const page=historyCalls.length;
    for(const [i,e] of result.entries.entries()){
      if((page===1 && i<6) || (page===5 && i<2)) continue;
      e.kind='activity'; e.item={type:'commandExecution',command:'检查文件',status:'completed'};
    }
  }
  return result;
};
"""

with sync_playwright() as p:
    browser=p.chromium.launch(channel='msedge',headless=True)
    page=browser.new_page(viewport={'width':370,'height':800})
    enter(page,'codex',SPARSE)
    page.evaluate('KhMobileWorkbench.prepareHistory = () => {}')
    page.locator('.wb-rail [data-action=select-group][data-id=journal]').first.click()
    expect(page.locator('#wb-stream')).to_contain_text('editor 历史消息 830')
    split_view(page,'codex')
    page.evaluate("KhMobileWorkbench.goToMember('editor')")
    reader=page.locator('.wb-split-col-stream[data-reader=editor]')
    reader.locator('[data-action=group-load-more]').click()
    page.wait_for_function('historyCalls.length === 5',timeout=30000)
    expect(reader).to_contain_text('editor 历史消息 1',timeout=30000)
    assert reader.locator('[data-action=group-load-more]').count() == 0
    assert page.evaluate('historyCalls.map(x=>x.editor)') == [791,631,471,311,151]
    print('PASS five sparse pages, visible history and advancing member cursor',flush=True)
    page.close()
    page=browser.new_page(viewport={'width':370,'height':800})
    long_sparse=SPARSE + r"""
    for(const id of ids) items[id]=Array.from({length:2000},(_,i)=>({
      id:`${id}-${i+1}`,order:i+1,createdAt:10000+i*2,type:'agentMessage',text:'当前内容 '+(i+1)}));
    const previous=window.testRequest;
    window.testRequest=async(method,path,body)=>{
      const result=await previous(method,path,body);
      if(method==='GET' && path.includes('/timeline?') && new URL(path,'http://test').searchParams.has('before'))
        for(const e of result.entries) {e.kind='activity';e.item={type:'commandExecution',command:'检查',status:'completed'};}
      return result;
    };
    """
    enter(page,'codex',long_sparse)
    page.evaluate('KhMobileWorkbench.prepareHistory = () => {}')
    page.locator('.wb-rail [data-action=select-group][data-id=journal]').first.click()
    expect(page.locator('#wb-stream')).to_contain_text('当前内容 2000')
    split_view(page,'codex')
    page.evaluate("KhMobileWorkbench.goToMember('editor')")
    reader=page.locator('.wb-split-col-stream[data-reader=editor]')
    reader.locator('[data-action=group-load-more]').click()
    page.wait_for_function("historyCalls.length === 8 && !document.querySelector('[data-reader=editor] [data-action=group-load-more]')?.disabled",timeout=30000)
    assert page.evaluate('historyCalls.map(x=>x.editor)') == [1961,1801,1641,1481,1321,1161,1001,841]
    expect(reader.locator('[data-action=group-load-more]')).to_be_enabled()
    print('PASS eight-page bound and manual continuation',flush=True)
    page.close()
    page=browser.new_page(viewport={'width':370,'height':800})
    delayed=SPARSE + r"""
    const previous=window.testRequest;
    window.testRequest=async(method,path,body)=>{
      if(method==='GET' && path.includes('/timeline?') &&
         new URL(path,'http://test').searchParams.has('before') && historyCalls.length===1)
        await new Promise(resolve=>{window.releaseSecondPage=resolve});
      return previous(method,path,body);
    };
    """
    enter(page,'codex',delayed)
    page.evaluate('KhMobileWorkbench.prepareHistory = () => {}')
    page.locator('.wb-rail [data-action=select-group][data-id=journal]').first.click()
    expect(page.locator('#wb-stream')).to_contain_text('editor 历史消息 830')
    split_view(page,'codex')
    page.evaluate("KhMobileWorkbench.goToMember('editor')")
    page.locator('.wb-split-col-stream[data-reader=editor] [data-action=group-load-more]').click()
    page.wait_for_function('!!window.releaseSecondPage',timeout=20000)
    page.evaluate("KhMobileWorkbench.goToMember('reviewer'); releaseSecondPage()")
    page.wait_for_function('historyCalls.length===2',timeout=10000)
    page.wait_for_timeout(500)
    assert page.evaluate('historyCalls.length') == 2
    print('PASS member switch stops subsequent reads',flush=True)
    browser.close()
