"""Exercise the shared collaboration manager at desktop and phone widths."""
from pathlib import Path
import os
from playwright.sync_api import sync_playwright, expect

root = Path(__file__).resolve().parents[2]
script = (root / 'kh-link-desktop/src/collab-manager.js').read_text(encoding='utf8')
style = (root / 'kh-link-desktop/src/collab-manager.css').read_text(encoding='utf8')

with sync_playwright() as pw:
    shell = next((Path(os.environ['LOCALAPPDATA']) / 'ms-playwright').glob('chromium_headless_shell-*/chrome-win/headless_shell.exe'))
    browser = pw.chromium.launch(executable_path=str(shell))
    for width, skin in ((380, 'codex'), (380, 'minimal'), (380, 'wechat'), (1100, 'codex')):
        page = browser.new_page(viewport={'width': width, 'height': 740})
        errors = []
        page.on('pageerror', lambda error: errors.append(str(error)))
        page.set_content(f'<html data-skin="{skin}"><body><button id="launch">open</button></body></html>')
        page.add_style_tag(content=(root / 'kh-link-desktop/src/styles.css').read_text(encoding='utf8'))
        page.add_style_tag(content=(root / 'kh-link-desktop/src/workbench.css').read_text(encoding='utf8'))
        if width < 600:
            page.evaluate("document.body.classList.add('mobile-wb')")
            page.add_style_tag(content=(root / 'android/app/src/main/assets/workbench/mobile.css').read_text(encoding='utf8'))
        page.add_style_tag(content=style)
        page.add_script_tag(content="""
          window.KhWorkbenchMd={renderMarkdown:s=>'<p>'+s.replaceAll('<','&lt;')+'</p>'};
          window.fail=false;window.empty=false;window.calls=[];
          window.KhWorkbench={api:async (method,route)=>{calls.push(route);
            if(fail) throw Error('读取失败');
            if(route.includes('/document?'))return {name:'COLLAB.md',content:'分工与协作'};
            if(empty)return {documents:[],communication:[],teamwork:[],directoryAvailable:false};
            return {documents:[{name:'COLLAB.md',path:'COLLAB.md'},{name:'Codex.md',path:'members/Codex.md'}],directoryAvailable:true,
              communication:[{at:1700000000000,kind:'handoff',fromName:'甲',text:'已转交给乙',deliveries:[{threadId:'member-2',text:'正文示例',truncated:true}]}],
              teamwork:[{at:1700000000000,name:'甲',role:'工程师',commands:3,files:['some/very-long-file-name.js']}]};}};
        """)
        page.add_script_tag(content=script)
        page.evaluate("KhCollabManager.open({id:'group-1',name:'协作群',members:[{threadId:'member-2',name:'乙'}]})")
        dialog = page.get_by_role('dialog', name='协作资料')
        expect(dialog.locator('.cm-file strong').get_by_text('COLLAB.md')).to_be_visible()
        page.get_by_role('button', name='通信记录 1').click()
        expect(dialog.get_by_text('已转交给乙')).to_be_visible()
        expect(dialog.get_by_text('发给 乙')).to_be_visible()
        expect(dialog.get_by_text('正文示例')).to_be_visible()
        expect(dialog.get_by_text('内容较长，记录已截断')).to_be_visible()
        page.get_by_role('button', name='工作记录 1').click()
        expect(dialog.get_by_text('3 条命令 · 1 个文件')).to_be_visible()
        page.screenshot(path=str(root / '.build' / f'collab-manager-{skin}-{width}.png'))
        page.get_by_role('button', name='协作文档 2').click()
        dialog.get_by_role('button', name='COLLAB.md').click()
        expect(dialog.get_by_text('分工与协作')).to_be_visible()
        page.get_by_role('button', name='返回资料列表').click()
        expect(dialog.locator('.cm-file strong').get_by_text('Codex.md')).to_be_visible()
        assert dialog.evaluate('e => e.scrollWidth <= e.clientWidth')
        page.get_by_role('button', name='关闭').click()
        page.evaluate('empty=true;KhCollabManager.open({id:"group-1",name:"协作群"})')
        expect(dialog.get_by_text('当前群组暂无可用的协作目录')).to_be_visible()
        page.get_by_role('button', name='关闭').click()
        page.evaluate('fail=true;KhCollabManager.open({id:"group-1",name:"协作群"})')
        expect(dialog.get_by_text('读取失败')).to_be_visible()
        page.evaluate('fail=false')
        page.get_by_role('button', name='重试').click()
        expect(dialog.get_by_text('当前群组暂无可用的协作目录')).to_be_visible()
        assert not errors, errors
        page.close()
    browser.close()
print('PASS shared collaboration manager, all skins, document, communication, work records, empty and retry')
