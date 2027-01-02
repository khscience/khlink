"""Desktop transcript summaries, readable tool detail and native mobile fallback."""
import os
import sys
from pathlib import Path

from playwright.sync_api import expect, sync_playwright

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / 'android/test'))
from workbench_latest_anchor import enter, split_view

FIXTURE = """
const entries = [
 {type:'commandExecution',text:'Get-Location; Get-Content test.md\\n\\nfixture output',status:'completed'},
 {type:'commandExecution',text:'Script completed\\nfull output'},
 {type:'fileChange',files:[{path:'src/sample.js'},{path:'test/sample.test.js'}],text:'修改 src/sample.js',status:'completed'},
 {type:'mcpToolCall',text:'codex_app · update_running_summary',progressLabel:'复验大群布局并安装本机试用版'},
 {type:'collabAgentToolCall',text:'协作：wait',collaboration:{action:'wait',members:[
   {id:'a',name:'甲',status:'completed'},{id:'b',name:'乙',status:'completed'}]}},
 {type:'collabAgentToolCall',text:'协作：wait',status:'completed'},
 {type:'collabAgentToolCall',text:'协作：wait',status:'completed'},
 {type:'contextCompaction',text:'上下文已自动压缩',status:'completed'},
 {type:'commandExecution',text:'Get-Content .secrets/token.txt',status:'failed'},
].map((v,i)=>({...v,id:'operation-'+i,order:i+1,createdAt:1234567890000+i}));
const priorRequest = window.testRequest;
const driverPrefs = {codexMode:'background',autoMinimizeForeground:false};
window.testRequest=async(method,route,body)=>{
 if(route==='/workbench/driver-settings') {
   if(method==='POST') driverPrefs.codexMode=body.mode;
   return {apps:[{id:'codex',name:'Codex',foreground:true,background:true,preferred:driverPrefs.codexMode}]};
 }
 if(route==='/workbench/prefs') {
   if(method==='POST') {
     if(window.rejectMinimize) throw new Error('测试保存失败');
     Object.assign(driverPrefs,body);
   }
   return {...driverPrefs};
 }
 const result=await priorRequest(method,route,body);
 if (route.includes('/threads/editor/items?')) return {...result,items:entries,hasMore:false};
 if (route.includes('/timeline?')) return {...result,entries:entries.map(v=>({kind:'activity',item:v,
   id:v.id,at:v.createdAt,order:v.order,threadId:'editor',backend:'codex'}))};
 return result;
};
"""


def verify(scope):
    overall = scope.locator('.wb-process-log')
    expect(overall).to_have_count(1)
    summary = overall.locator(':scope > summary')
    expect(summary).to_have_text('执行过程 · 2 条命令 · 2 个文件 · 5 项其他操作 · 含失败项')
    expect(overall.locator('.wb-process-record').first).to_be_hidden()
    summary.press('Enter')
    expect(overall).to_have_attribute('open', '')
    records = overall.locator('.wb-process-record')
    expect(records).to_have_count(7)
    commands = overall.locator('[data-process-kind=command]')
    expect(commands.first.locator('summary')).to_have_text('已运行 Get-Location; Get-Content test.md')
    commands.first.locator('summary').click()
    expect(commands.first.locator('.wb-steps-body')).to_be_visible()
    expect(commands.first.locator('.wb-steps-body')).to_contain_text('full output')
    expect(commands.last.locator('summary')).to_have_text('运行了命令 · 失败')
    expect(scope.locator('[data-process-kind=tool] > summary')).to_have_text('复验大群布局并安装本机试用版')
    collab = scope.locator('[data-process-kind=collaboration]')
    expect(collab.first.locator('summary')).to_have_text('2 个智能体 已完成')
    expect(collab.first.locator('.wb-process-member')).to_have_count(2)
    collab.first.locator('summary').click()
    expect(collab.first.locator('.wb-steps-body')).to_contain_text('甲、乙')
    expect(collab.last.locator('summary')).to_have_text('等待智能体')
    expect(collab.last.locator('.wb-step-body')).to_have_count(2)
    expect(scope.locator('[data-process-kind=compaction] > summary')).to_have_text('上下文已压缩')
    scope.page.evaluate('KhWorkbench.refreshCurrent()')
    expect(overall).to_have_attribute('open', '')
    expect(commands.first.locator('.wb-steps-body')).to_contain_text('full output')
    summary.click()
    expect(records.first).to_be_hidden()


def verify_setting(page):
    # Only the conversation's own menu (mute, rename) sits here; settings do not.
    expect(page.locator('#wb-stage .wb-stage-actions button:not([data-action=thread-more-menu])')).to_have_count(0)
    expect(page.locator('.wb-driver-prefs')).to_have_count(0)
    page.get_by_role('button', name='设置', exact=True).click()
    expect(page.get_by_role('heading', name='设置', exact=True)).to_be_visible()
    expect(page.get_by_role('tab', name='通用')).to_have_attribute('aria-selected', 'true')
    tab = page.get_by_role('tab', name='应用运行方式')
    tab.click()
    panel = page.get_by_role('tabpanel', name='应用运行方式')
    expect(panel).to_be_visible()
    panel.get_by_role('button', name='前台', exact=True).click()
    expect(panel.get_by_role('button', name='前台', exact=True)).to_have_attribute('aria-pressed', 'true')
    toggle = panel.get_by_role('switch', name='前台操作后自动最小化')
    switch_label = panel.locator('label.app-drivers-toggle')
    switch_label.click()
    expect(toggle).to_be_checked()
    expect(panel.get_by_role('status')).to_have_text('已保存到这台电脑')
    tab.press('ArrowDown')
    expect(page.get_by_role('tabpanel', name='账户与设备')).to_be_visible()
    page.get_by_role('tab', name='账户与设备').press('ArrowUp')
    expect(toggle).to_be_checked()
    page.evaluate('window.rejectMinimize = true')
    switch_label.click()
    expect(panel.get_by_role('status')).to_contain_text('测试保存失败')
    expect(toggle).to_be_checked()
    page.get_by_role('button', name='返回', exact=True).click()
    expect(page.locator('#workbench-view')).to_be_visible()
    expect(page.locator('#wb-stage')).to_be_visible()
    page.locator('#sheet-driver-settings').evaluate('(element) => element.click()')
    expect(panel).to_be_visible()


if __name__ == '__main__':
    with sync_playwright() as manager:
        shell = next((Path(os.getenv('LOCALAPPDATA', '')) / 'ms-playwright').glob('chromium_headless_shell-*/chrome-win/headless_shell.exe'), None)
        browser = manager.chromium.launch(executable_path=str(shell) if shell else None)
        for kind in ('thread','timeline','split','mobile'):
            page = browser.new_page(viewport={'width':390 if kind=='mobile' else 1440,'height':900})
            errors = []
            page.on('pageerror',lambda error: errors.append(str(error)))
            enter(page,'codex' if kind=='mobile' else 'desktop',FIXTURE)
            action, id = ('select-thread','editor') if kind in ('thread','mobile') else ('select-group','journal')
            page.locator(f'.wb-rail [data-action={action}][data-id={id}]').first.click()
            if kind=='split': split_view(page,'desktop')
            if kind=='mobile':
                expect(page.locator('.wb-steps.m-process').first).to_be_visible()
                expect(page.locator('.wb-process-record')).to_have_count(0)
            else:
                scope = page.locator('.wb-member-window[data-source-thread=editor]') if kind=='split' else page.locator('#wb-stream')
                verify(scope)
                expect(page.locator('.wb-driver-prefs')).to_have_count(0)
                if kind == 'thread':
                    verify_setting(page)
            assert not errors, errors
            print('PASS process transcript',kind,flush=True)
            page.close()
        browser.close()
