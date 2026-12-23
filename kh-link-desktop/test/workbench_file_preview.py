"""Exercise one file drawer from direct chats, attachments, and group member panes."""
import functools
import http.server
import json
from pathlib import Path
import subprocess
from time import monotonic
import tempfile
import threading
import traceback

from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[2]
PIXEL = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aGA0AAAAASUVORK5CYII='

FIXTURE = """
const threads = [
  {id:'alpha', title:'测试对话', backend:'codex', cwd:PROJECT},
  {id:'beta', title:'测试同事', backend:'claude', cwd:OTHER},
];
const group = {id:'case', name:'附件测试组', mode:'parallel',
  members:threads.map(t => ({threadId:t.id,backend:t.backend,role:t.title,cwd:t.cwd}))};
const image = 'data:image/png;base64,' + PIXEL;
const text = '预览文件：`录屏 样例.webm` · [图片](%E6%B5%B7%E6%8A%A5.png) · `测试.pdf` · `说明.txt` · `清单.docx`';
const item = {id:'sample',type:'agentMessage',text,images:[image,{ref:'remote-photo'}],createdAt:20,order:20};
const items = {alpha:[item], beta:[{...item,id:'sample-beta',text:'`录屏 样例.webm`'}]};
window.calls = [];
window.__TAURI__ = {app:{getVersion:async()=>'test'}, event:{listen:async()=>()=>{}}, core:{invoke:async(cmd,args={})=>{
  calls.push({cmd,args});
  if (cmd === 'workbench_request') {
    const route = args.route;
    if (route.endsWith('/bootstrap')) return {threads,groups:[group],seq:1,workspace:PROJECT};
    if (route.includes('/items?')) return {items:items[route.split('/')[3]] || []};
    if (route.includes('/workbench/image?')) {
      await new Promise(resolve => setTimeout(resolve,120));
      return {dataUrl:image, mimeType:'image/png'};
    }
    if (route.includes('/timeline?')) {
      const entries = group.members.flatMap(member => items[member.threadId].map(message =>
        ({...message,...member,kind:'agent',at:message.createdAt})));
      return {group,members:group.members,entries,limitPerMember:80};
    }
    return {};
  }
  if (cmd === 'workbench_read_file') {
    const path = args.relPath;
    const ext = path.split('.').pop();
    const result = {path,ext,fullPath: args.cwd + '/' + path,size:42};
    if (ext === 'png') return {...result,isImage:true,imageDataUrl:image};
    if (ext === 'docx') return {...result,binary:true};
    if (ext === 'txt') return {...result,content:'文本说明内容'};
    return {...result,previewKind:ext === 'pdf' ? 'pdf' : 'video'};
  }
  if (cmd === 'media_preview_open') {
    const id = (args.file.endsWith('.pdf') ? 'b' : 'a').repeat(32);
    return {id,url:ORIGIN + id + '/media'};
  }
  return {};
}}};
"""


class MediaHandler(http.server.SimpleHTTPRequestHandler):
    def guess_type(self, path):
        if Path(path).name != 'media':
            return super().guess_type(path)
        return 'application/pdf' if Path(path).parent.name.startswith('b') else 'video/webm'

    def do_GET(self):
        header = self.headers.get('Range')
        if not header or self.guess_type(self.path) != 'video/webm':
            return super().do_GET()
        path = Path(self.translate_path(self.path))
        with path.open('rb') as video:
            length = path.stat().st_size
            offset, _, stop = header.removeprefix('bytes=').partition('-')
            start = int(offset)
            end = min(length - 1, int(stop)) if stop else length - 1
            self.send_response(206)
            self.send_header('Content-Type', 'video/webm')
            self.send_header('Accept-Ranges', 'bytes')
            self.send_header('Content-Range', f'bytes {start}-{end}/{length}')
            self.send_header('Content-Length', str(end - start + 1))
            self.end_headers()
            video.seek(start)
            self.wfile.write(video.read(end - start + 1))


def verify(page, origin, project, other):
    init = FIXTURE
    for token, value in (('PROJECT', project), ('OTHER', other), ('ORIGIN', origin), ('PIXEL', PIXEL)):
        init = init.replace(token, json.dumps(value))
    page.add_init_script(init)
    page.goto((ROOT / 'kh-link-desktop/src/index.html').as_uri())
    page.evaluate("KhProfiles.navigate('workbench')")
    page.evaluate("KhWorkbench.reloadIndex()")
    page.locator('[data-action=select-thread][data-id=alpha]').click()
    chat = page.locator('#wb-stream')
    drawer = page.locator('#chrome-side-drawer')

    chat.locator('[data-action=open-lightbox]').first.click()
    expect(drawer.locator('.cd-img-preview img')).to_be_visible()
    expect(page.locator('.wb-lightbox-backdrop')).to_have_count(0)
    drawer.get_by_role('button', name='下一张').click()
    expect(drawer.locator('.cd-img-preview img')).to_have_attribute('alt', '对话图片 2')
    assert page.evaluate("calls.filter(call=>call.args.route?.includes('/workbench/image?')).length") == 1

    chat.get_by_role('button', name='图片', exact=True).click()
    expect(drawer.locator('.cd-img-preview img')).to_have_attribute('alt', '海报.png')
    with page.expect_response(lambda response: response.url == origin + 'b' * 32 + '/media') as pdf:
        chat.get_by_role('button', name='测试.pdf').click()
    assert pdf.value.ok and pdf.value.headers['content-type'] == 'application/pdf'
    expect(drawer.locator('iframe[title="测试.pdf"]')).to_have_attribute('src', origin + 'b' * 32 + '/media')
    chat.get_by_role('button', name='说明.txt').click()
    expect(drawer.locator('.cd-code-scroll')).to_contain_text('文本说明内容')
    chat.get_by_role('button', name='清单.docx').click()
    expect(drawer.locator('.cd-file-unavailable')).to_contain_text('此格式暂不支持内嵌预览')
    assert not page.evaluate("calls.some(call=>call.cmd==='workbench_open_path')")
    drawer.locator('.cd-file-unavailable [data-cd=file-open-default]').click()
    assert page.evaluate("calls.find(call=>call.cmd==='workbench_open_path').args.kind") == 'default-app'

    chat.get_by_role('button', name='录屏 样例.webm').click()
    video = drawer.locator('video')
    expect(video).to_be_visible()
    video.evaluate("player => { player.muted = true; player.play().catch(error => { window.playError = error.message; }); }")
    deadline = monotonic() + 8
    while True:
        status = video.evaluate("""player => ({
            time:player.currentTime, error:player.error?.message || window.playError, state:player.readyState,
            network:player.networkState, paused:player.paused, duration:player.duration, source:player.currentSrc
        })""")
        if status['time'] > 0:
            break
        assert not status['error'] and monotonic() < deadline, status
        page.wait_for_timeout(100)
    video.evaluate("player => { player.currentTime = 1.5; }")
    page.wait_for_function("document.querySelector('video').currentTime >= 1.5", polling=100)
    video.evaluate("player => window.originalPlayer = player")
    drawer.locator('[data-cd=files-toggle-tree]').click()
    assert video.evaluate("player => player === window.originalPlayer")
    drawer.locator('.cd-file-tab.is-active [data-cd=tab-close]').click()
    page.wait_for_function("calls.some(call=>call.cmd==='html_preview_close' && call.args.id==='a'.repeat(32))")

    page.locator('[data-action=select-group][data-id=case]').click()
    expect(drawer).to_be_hidden()
    page.locator('#wb-g-head [data-mode=split]').click()
    member = page.locator('.wb-member-window[data-source-thread=beta]')
    member.get_by_role('button', name='录屏 样例.webm').click()
    expect(drawer.locator('video')).to_be_visible()
    assert page.evaluate("calls.filter(call=>call.cmd==='workbench_read_file').at(-1).args.cwd") == other
    page.locator('[data-action=select-thread][data-id=alpha]').click()
    expect(drawer).to_be_visible()
    expect(drawer.locator('.cd-file-tab-name', has_text='清单.docx')).to_be_visible()


if __name__ == '__main__':
    with tempfile.TemporaryDirectory(prefix='khlink-media-test-') as temp, sync_playwright() as playwright:
        path = Path(temp)
        for key in ('a', 'b'):
            (path / (key * 32)).mkdir()
        subprocess.run(['ffmpeg', '-loglevel', 'error', '-f', 'lavfi', '-i', 'color=blue:duration=3:size=96x64:rate=10',
                        '-c:v', 'libvpx', '-f', 'webm', str(path / ('a' * 32) / 'media')], check=True)
        handler = functools.partial(MediaHandler, directory=temp)
        with http.server.ThreadingHTTPServer(('127.0.0.1', 0), handler) as server:
            threading.Thread(target=server.serve_forever, daemon=True).start()
            browser = playwright.chromium.launch(channel='msedge')
            try:
                pdf = browser.new_page()
                pdf.set_content('<h1>预览测试文档</h1>')
                pdf.pdf(path=path / ('b' * 32) / 'media')
                pdf.close()
                page = browser.new_page(viewport={'width': 1440, 'height': 900})
                page.set_default_timeout(10000)
                verify(page, f'http://127.0.0.1:{server.server_port}/', temp, str(path / 'other'))
                print('PASS desktop gallery, document fallback, PDF drawer, playable and seekable video, and group member file routing')
            except Exception:
                traceback.print_exc()
                raise
            finally:
                browser.close()
                server.shutdown()
