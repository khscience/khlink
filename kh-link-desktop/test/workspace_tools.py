"""Exercise the five desktop tools in Edge using scratch projects and a loopback preview."""
import functools
import http.server
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import threading
import traceback
from playwright.sync_api import sync_playwright, expect

ROOT = Path(__file__).resolve().parents[2]


def verify(page, project, other, preview_url, screenshots):
    def native(cmd, args):
        cwd = Path(args.get("cwd", str(project))).resolve()
        assert cwd in (project, other)
        if cmd == "workbench_list_files":
            query = args.get("query") or ""
            return {"entries": [{"path": p.name, "name": p.name, "size": p.stat().st_size, "depth": 0}
                                for p in cwd.glob("*.md") if query in p.name]}
        if cmd == "workbench_read_file":
            target = (cwd / args["relPath"]).resolve()
            assert target.parent == cwd
            return {"path": target.name, "fullPath": str(target), "content": target.read_text(encoding="utf8"),
                    "size": target.stat().st_size, "ext": target.suffix[1:], "lineCount": 2}
        if cmd == "workbench_file_info":
            target = (cwd / args["path"]).resolve(strict=True)
            return {"fullPath": str(target), "relativePath": target.relative_to(cwd).as_posix() if target != cwd else None,
                    "isDir": target.is_dir()}
        if cmd == "workbench_git_diff":
            if cwd == other:
                return {"isRepo": False, "files": []}
            diff = subprocess.check_output(["git", "diff"], cwd=cwd, encoding="utf8")
            return {"isRepo": True, "branch": "main", "diff": diff, "files": [
                {"path": "guide.md", "status": "M", "unstaged": True, "added": 1, "removed": 1}],
                    "totalAdded": 1, "totalRemoved": 1}
        raise ValueError(cmd)

    page.expose_function("nativeTool", native)
    fixture = """
      const threads=[['alpha','主对话',PROJECT],['beta','参考对话',OTHER],['gamma','同目录对话',PROJECT]].map(([id,title,cwd])=>({id,title,cwd,backend:'codex',updatedAt:4}));
      let messages = [{id:'reply',type:'agentMessage',text:'校验完成。HTML 文件：`样例 #1.html`，[查看第 2 行](%E6%A0%B7%E4%BE%8B%20%231.html#L2)。[不存在的文件](missing.md) · [官网](https://example.com/file)',createdAt:1}];
      const terminals = new Map();
      window.terminalCalls=[];
      window.previewCalls=[];
      window.shellCalls=[];
      Object.defineProperty(navigator,'clipboard',{value: {writeText: async text => window.copiedPath=text}});
      window.terminalOutput=(id,text)=>terminals.get(id).onmessage(btoa(text));
      window.__TAURI__={app:{getVersion:async()=>'test'},event:{listen:async()=>()=>{}},core:{Channel: class {}, invoke:async(cmd,args={})=>{
        if(cmd==='workbench_request'){
          const r=args.route;
          if(r.endsWith('/bootstrap'))return {threads,groups:[],seq:1,workspace:PROJECT,backends:[]};
          if(r.includes('/items?')){
            if(window.holdSide){delete window.holdSide;await new Promise(ok=>window.releaseSide=ok)}
            return {items:messages};
          }
          if(r==='/workbench/command'){messages.push({id:'answer',text:args.body.args.text,type:'userMessage'});return {ok:true,result:{accepted:true}}}
          return {};
        }
        if(cmd.startsWith('terminal_')){
          const {output,...request}=args;
          window.terminalCalls.push({cmd,...request});
          if(cmd==='terminal_open'){
            terminals.set(args.id, output);
            terminalOutput(args.id, '\\x1b[6nPS ' + args.cwd + '> ');
          } else if(cmd==='terminal_close') terminals.delete(args.id);
          return;
        }
        if(cmd==='html_preview_open'){
          previewCalls.push({cmd,...args});
          const id='a'.repeat(32);
          return {id,url:PREVIEW + id + '/view'};
        }
        if(cmd==='html_preview_close') { previewCalls.push({cmd,...args}); return; }
        if(cmd==='workbench_open_path' || cmd==='workbench_open_url') { shellCalls.push({cmd,...args}); return; }
        if(cmd==='workbench_file_info'){
          if(args.path==='missing.md') throw Error('文件不存在');
          if(window.pauseFileInfo){ window.pauseFileInfo=false; await new Promise(ok=>window.releaseFileInfo=ok); }
        }
        if(['workbench_file_info','workbench_read_file','workbench_list_files','workbench_git_diff'].includes(cmd))return nativeTool(cmd,args);
        return {};
      }}};
      localStorage.setItem('khlink.browserUrl',PREVIEW);
    """
    page.add_init_script(fixture.replace("PROJECT", json.dumps(str(project))).replace("OTHER", json.dumps(str(other))).replace("PREVIEW", json.dumps(preview_url)))
    page.goto((ROOT / 'kh-link-desktop/src/index.html').as_uri())
    page.wait_for_selector('.wb-thread-row')
    page.evaluate("KhWorkbench.selectThread('alpha')")
    expect(page.locator('#wb-stage-head [data-action=open-terminal]')).to_have_count(0)
    tool = lambda t: page.locator(f'.tb-tool-btn[data-tool={t}]').click()
    action = lambda a: page.locator(f'[data-cd={a}]').first.click()
    link = page.locator('#wb-stream .wb-path-pill', has_text='样例 #1.html')
    menu = page.locator('#wb-ctx-menu')
    item = lambda label: menu.get_by_role('button', name=label, exact=True)
    link.click(button='right')
    expect(item('用默认应用打开')).to_be_visible()
    expect(menu.locator('.wb-ctx-head small')).to_have_text(str(project / '样例 #1.html'))
    assert not page.evaluate('shellCalls.length'), 'Opening the menu activated a file'
    if screenshots: page.screenshot(path=str(screenshots / 'desktop-file-context.png'))
    item('用默认应用打开').click()
    link.press('Shift+F10')
    item('选择其他应用…').click()
    link.click(button='right')
    item('在所在文件夹中定位').click()
    assert page.evaluate('shellCalls.map(({path,cwd,kind})=>[path,cwd,kind])') == [
        ['样例 #1.html', str(project), kind] for kind in ('default-app','open-with','reveal')
    ]
    link.click(button='right')
    item('复制完整路径').click()
    assert page.evaluate('copiedPath') == str(project / '样例 #1.html')
    link.click(button='right')
    item('复制项目相对路径').click()
    assert page.evaluate('copiedPath') == '样例 #1.html'
    link.press('Shift+F10')
    expect(item('在 khLink 中查看')).to_be_focused()
    page.keyboard.press('End')
    expect(item('复制项目相对路径')).to_be_focused()
    page.keyboard.press('Escape')
    expect(link).to_be_focused()
    page.locator('#wb-stream [data-open-path="missing.md"]').click(button='right')
    expect(menu).to_contain_text('文件不存在')
    expect(item('用默认应用打开')).to_have_count(0)
    item('复制链接中的路径').click()
    assert page.evaluate('copiedPath') == 'missing.md'
    page.evaluate('window.pauseFileInfo=true')
    link.click(button='right')
    page.wait_for_function('typeof releaseFileInfo === "function"')
    page.locator('#wb-stream .wb-link', has_text='官网').click(button='right')
    page.evaluate('releaseFileInfo()')
    item('复制链接地址').click()
    assert page.evaluate('copiedPath') == 'https://example.com/file'
    page.locator('#wb-stage-head [data-action="open-folder"]').click(button='right')
    expect(item('打开文件夹')).to_be_visible()
    expect(item('选择其他应用…')).to_have_count(0)
    page.keyboard.press('Escape')
    link.click()
    expect(page.locator('.cd-code-scroll')).to_contain_text('<h1>源码内容</h1>')
    expect(page.locator('.cd-html-preview')).to_have_count(0)
    action('html-preview')
    preview = page.frame_locator('.cd-html-preview')
    preview.get_by_role('button', name='更新内容').click()
    expect(preview.locator('output')).to_have_text('预览已交互')
    if screenshots: page.screenshot(path=str(screenshots / 'desktop-html-preview.png'))
    action('files-toggle-tree')
    expect(preview.locator('output')).to_have_text('预览已交互')
    action('html-refresh')
    expect(preview.locator('output')).to_have_text('未点击')
    # Right sidebar is bound per conversation window: switching away hides alpha's HTML file even in the same project.
    page.evaluate("KhWorkbench.selectThread('gamma')")
    expect(page.locator('#chrome-side-drawer')).to_be_hidden()
    expect(page.locator('.cd-html-preview')).to_have_count(0)
    tool('files')
    expect(page.locator('.cd-file-tab')).to_have_count(0)
    tool('files')
    expect(page.locator('#chrome-side-drawer')).to_be_hidden()
    # Switching to another project also keeps the drawer isolated, and returning to alpha restores the HTML preview.
    page.evaluate("KhWorkbench.selectThread('beta')")
    expect(page.locator('#chrome-side-drawer')).to_be_hidden()
    page.evaluate("KhWorkbench.selectThread('alpha')")
    expect(page.locator('#chrome-side-drawer')).to_be_visible()
    expect(page.locator('.cd-file-tab')).to_have_count(1)
    expect(page.locator('.cd-html-preview')).to_have_count(1)
    page.locator('#wb-stream .wb-file-link', has_text='查看第 2 行').click()
    expect(page.locator('.cd-code-row.is-hl')).to_have_attribute('data-ln','2')
    action('tab-close')
    page.wait_for_function("previewCalls.some(packet => packet.cmd === 'html_preview_close')")
    tool('browser')
    frame = page.frame_locator('#cd-browser-frame')
    frame.locator('input').fill('保留网页表单')
    page.locator('[data-vp=tablet]').click()
    page.wait_for_function("document.querySelector('#cd-browser-frame').clientWidth===768")
    expect(frame.locator('input')).to_have_value('保留网页表单')
    page.locator('[data-vp=mobile]').click()
    page.locator('[data-z="0.5"]').click()
    page.wait_for_function("document.querySelector('#cd-browser-frame').clientWidth===390")
    expect(frame.locator('input')).to_have_value('保留网页表单')
    page.locator('#cd-url-input').fill(preview_url+'?second')
    with page.expect_event('framenavigated', predicate=lambda frame: frame.url == preview_url+'?second') as navigated:
        page.locator('#cd-url-input').press('Enter')
    navigated.value.wait_for_load_state('load')
    action('browser-back')
    expect(page.locator('#cd-url-input')).to_have_value(preview_url)
    tool('diff')
    expect(page.locator('.cd-diff-cards')).to_contain_text('new value')
    page.locator('[data-f=staged]').click()
    expect(page.locator('.cd-diff-cards')).to_contain_text('没有改动')
    page.locator('[data-f=unstaged]').click()
    page.locator('[data-m=split]').click()
    action('diff-open-file')
    expect(page.locator('.cd-code-row').last).to_contain_text('new value')
    action('file-toggle-md')
    expect(page.locator('.cd-md-preview')).to_contain_text('new value')
    expect(page.locator('.cd-md-preview')).to_have_attribute('data-md-theme', 'wechat')
    theme_select = page.locator('[data-cd=md-theme]')
    expect(theme_select).to_be_visible()
    page.evaluate("window.__mdPreviewNode = document.querySelector('.cd-md-preview')")
    theme_select.select_option('warm')
    expect(page.locator('.cd-md-preview')).to_have_attribute('data-md-theme', 'warm')
    theme_select.select_option('night')
    expect(page.locator('.cd-md-preview')).to_have_attribute('data-md-theme', 'night')
    assert page.evaluate("window.__mdPreviewNode === document.querySelector('.cd-md-preview') && localStorage.getItem('khlink.mdReaderTheme') === 'night'")
    theme_select.select_option('wechat')
    action('files-toggle-tree')
    page.locator('#cd-files-search').fill('guide')
    expect(page.locator('[data-cd=file-open]')).to_have_count(1)
    page.locator('[data-cd=file-open]').click(button='right')
    expect(item('用默认应用打开')).to_be_visible()
    page.keyboard.press('Escape')
    if screenshots: page.screenshot(path=str(screenshots / 'desktop-tools-files.png'))
    tool('sidechat')
    box = page.locator('#cd-sidechat-input')
    box.fill('参考资料草稿')
    page.evaluate("window.holdSide=true")
    action('sidechat-refresh')
    box.focus()
    box.evaluate('(e)=>e.setSelectionRange(1,4)')
    page.evaluate('releaseSide()')
    page.wait_for_function("document.activeElement.id==='cd-sidechat-input' && document.activeElement.selectionStart===1 && document.activeElement.selectionEnd===4")
    box.press('Enter')
    expect(page.locator('#cd-sidechat-stream')).to_contain_text('参考资料草稿')
    tool('terminal')
    dock = page.locator('#chrome-term-drawer')
    panes = dock.locator('#terminal-panes')
    term_input = panes.locator('.xterm-helper-textarea')
    text_rows = panes.locator('.xterm-rows')
    expect(text_rows).to_contain_text(str(project))
    first = page.evaluate('terminalCalls.find(call => call.cmd === "terminal_open").id')
    page.wait_for_function(r"(id)=>terminalCalls.some(r=>r.id===id && r.cmd==='terminal_write' && r.data==='\x1b[1;1R')", arg=first)
    page.evaluate('terminalCalls = terminalCalls.filter(call => call.cmd !== "terminal_write")')
    term_input.press('x')
    term_input.press('Enter')
    term_input.press('Control+c')
    page.wait_for_function(r"(id)=>terminalCalls.filter(r=>r.id===id && r.cmd==='terminal_write').map(r=>r.data).join('')==='x\r\x03'", arg=first)
    term_input.press('Control+k')
    expect(page.locator('#wb-palette-input')).to_have_count(0)
    page.keyboard.press('Control+`')
    expect(dock).to_be_hidden()
    page.evaluate("(id) => terminalOutput(id, '\\r\\noutput while hidden')", first)
    tool('terminal')
    expect(text_rows).to_contain_text('output while hidden')
    dock.get_by_role('button', name='左右分屏').click()
    expect(term_input).to_have_count(2)
    left, right = [item.bounding_box() for item in panes.locator('.terminal-pane').all()]
    assert left['x'] < right['x'] and abs(left['y']-right['y']) < 1
    second = page.evaluate('terminalCalls.filter(call => call.cmd === "terminal_open").at(-1).id')
    term_input.last.press('y')
    page.wait_for_function("(id)=>terminalCalls.some(r=>r.id===id && r.cmd==='terminal_write' && r.data==='y')", arg=second)
    term_input.last.press('Control+Alt+BracketLeft')
    expect(term_input.first).to_be_focused()
    term_input.first.press('Control+Shift+A')
    dock.get_by_role('button', name='引用选区').click()
    assert 'output while hidden' in page.locator('#wb-composer-input').input_value()
    assert '终端输出（PowerShell 1）' in page.locator('#wb-composer-input').input_value()
    box.focus()
    page.evaluate("(id) => terminalOutput(id, '\\r\\nstreaming while unfocused')", first)
    expect(text_rows.first).to_contain_text('streaming while unfocused')
    expect(box).to_be_focused()
    dock.get_by_role('button', name='上下分屏').click()
    expect(term_input).to_have_count(3)
    upper, lower = [item.bounding_box() for item in panes.locator('.terminal-pane').all()[:2]]
    assert upper['y'] < lower['y'] and abs(upper['x']-lower['x']) < 1
    resizer = dock.get_by_role('separator',name='终端高度')
    prior = dock.bounding_box()['height']
    resizer.press('ArrowUp')
    assert dock.bounding_box()['height'] > prior
    before_drag = dock.bounding_box()['height']
    handle = resizer.bounding_box()
    x, y = handle['x'] + 48, handle['y'] + 2
    page.mouse.move(x, y)
    page.mouse.down()
    page.mouse.move(x, y - 42, steps=4)
    page.mouse.up()
    assert dock.bounding_box()['height'] >= before_drag + 40
    dock.get_by_role('button', name='新建终端').click()
    expect(term_input).to_have_count(1)
    expect(dock.locator('.terminal-session-picker')).to_have_count(4)
    dock.get_by_role('button', name='结束当前终端').click()
    expect(term_input).to_have_count(3)
    page.evaluate("KhWorkbench.selectThread('gamma')")
    expect(term_input).to_have_count(0)
    expect(dock.locator('#terminal-path')).to_have_text(str(project))
    dock.get_by_role('button', name='打开 PowerShell').click()
    expect(text_rows).to_contain_text(str(project))
    expect(text_rows).not_to_contain_text('output while hidden')
    page.evaluate("KhWorkbench.selectThread('beta')")
    expect(dock.locator('#terminal-path')).to_have_text(str(other))
    dock.get_by_role('button', name='打开 PowerShell').click()
    expect(text_rows).to_contain_text(str(other))
    page.evaluate("KhWorkbench.selectThread('alpha')")
    expect(text_rows.first).to_contain_text('output while hidden')
    if screenshots: page.screenshot(path=str(screenshots / 'desktop-tools-terminal.png'))
    dock.get_by_role('button', name='收起终端').click()
    page.evaluate("KhWorkbench.selectThread('beta')")
    page.set_viewport_size({'width':860,'height':700})
    tool('files')
    expect(page.locator('#cd-files-search')).to_have_value('')
    expect(page.locator('[data-cd=file-open]')).to_contain_text('notes.md')
    page.locator('#cd-files-search').press('Escape')
    expect(page.locator('#chrome-side-drawer')).to_be_hidden()
    expect(page.locator('[data-tool=files]')).to_be_focused()


if __name__ == '__main__':
    dest = Path(sys.argv[1]) if len(sys.argv)>1 else None
    if dest: dest.mkdir(parents=True,exist_ok=True)
    with tempfile.TemporaryDirectory(prefix='kh-tools-') as tmp:
        project=Path(tmp,'alpha'); other=Path(tmp,'beta'); project.mkdir(); other.mkdir()
        subprocess.run(['git','init','-q'],cwd=project,check=True)
        doc = project/'guide.md'; doc.write_text('# Guide\nold value',encoding='utf8')
        subprocess.run(['git','add','guide.md'],cwd=project,check=True)
        doc.write_text('# Guide\nnew value',encoding='utf8')
        (other/'notes.md').write_text('# Other',encoding='utf8')
        (project/'index.html').write_text('<input aria-label="Local preview">',encoding='utf8')
        (project/'样例 #1.html').write_text('<!doctype html>\n<h1>源码内容</h1>',encoding='utf8')
        preview_dir = project / ('a' * 32)
        preview_dir.mkdir()
        (preview_dir / 'view').write_text(
            '<meta charset="utf-8"><button onclick="document.querySelector(\'output\').textContent=\'预览已交互\'">更新内容</button><output>未点击</output>',
            encoding='utf8')
        class Handler(http.server.SimpleHTTPRequestHandler):
            def guess_type(self, path):
                return 'text/html; charset=utf-8' if Path(path).name == 'view' else super().guess_type(path)

        handler=functools.partial(Handler,directory=str(project))
        with http.server.ThreadingHTTPServer(('127.0.0.1',0),handler) as server, sync_playwright() as pw:
            threading.Thread(target=server.serve_forever,daemon=True).start()
            browser=pw.chromium.launch(channel='msedge')
            try:
                page=browser.new_page(viewport={'width':1350,'height':840})
                page.set_default_timeout(12000)
                verify(page,project,other,f'http://127.0.0.1:{server.server_port}/',dest)
                print('PASS file and link menus, browser preview, temporary project files and Git, terminal and side chat',flush=True)
            except Exception:
                traceback.print_exc()
                raise
            finally:
                browser.close()
                server.shutdown()
