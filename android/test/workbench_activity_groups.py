"""Render mobile history from the workbench bridge, including split command outputs."""

from pathlib import Path
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[2]
ASSETS = [ROOT / "android/app/src/main/assets/workbench", ROOT / "kh-link-desktop/src"]
ORIGIN = "https://workbench.khlink.invalid/"


def serve(route):
    for directory in ASSETS:
        path = directory / route.request.url.removeprefix(ORIGIN)
        if path.is_file():
            route.fulfill(path=path)
            return
    route.abort()


BRIDGE = """
const thread = {id: 'qa-thread', backend: 'codex', title: '部署检查', status: 'idle'};
const items = [];
function add(type, text, props = {}) {
  const i = items.length;
  items.push({id: 'record-' + i, order: i, createdAt: 1796000000000 + i, type, text, ...props});
}
function batch(n) {
  for (let i = 1; i <= n; i++) {
    add('reasoning', i % 2 ? ' [] ' : '{}');
    add('commandExecution', '读取文件 ' + i, {status:'completed'});
    add('hidden', '');
    add('commandExecution', 'Script completed: 输出 ' + i, {status:'completed'});
    add('plan', 'AskUserQuestion');
    add('agentMessage', i % 2 ? '' : '   ');
  }
}
add('userMessage', '请部署');
add('agentMessage', '我会先核对版本。');
batch(18);
add('agentMessage', '已核对版本，开始安装。');
batch(8);
add('agentMessage', '安装完成。');
window.KhAndroid = {send(id, method, route) {
  if (route.includes('/events?')) return;
  let value = {};
  if (route === '/workbench/bootstrap') value = {groups:[], threads:[thread], prefs:{}, seq:1};
  if (route.includes('/items?')) value = {items};
  queueMicrotask(() => acceptWorkbench(id, true, JSON.stringify({value})));
}};
"""

with sync_playwright() as playwright:
    browser = playwright.chromium.launch(channel="msedge")
    for skin in ("codex", "minimal", "wechat"):
        page = browser.new_page(viewport={"width": 370, "height": 800}, is_mobile=True, has_touch=True)
        page.route(ORIGIN + "**", serve)
        page.add_init_script(BRIDGE)
        page.goto(ORIGIN + "mobile.html")
        page.evaluate("id => applyWorkbenchTheme({id, tokens: {}})", skin)
        page.locator('[data-action=select-thread][data-id=qa-thread]').click()
        rows = page.locator("#wb-stream .m-process")
        rows.first.wait_for()
        assert rows.count() == 2
        summaries = rows.locator(":scope > summary .wb-steps-text").all_text_contents()
        prefix = "执行过程 · " if skin == "codex" else ""
        assert summaries == [prefix + "18 条命令", prefix + "8 条命令"], summaries
        if skin == "codex":
            assert rows.first.evaluate("e => getComputedStyle(e).borderRadius") == "0px"
            summary = rows.first.locator(":scope > summary")
            assert summary.evaluate("e => getComputedStyle(e).borderBottomStyle") == "solid"
            assert summary.bounding_box()["height"] >= 40
            text_start = page.locator(".wb-msg.is-agent .wb-msg-bubble").first.bounding_box()["x"]
            assert abs(summary.bounding_box()["x"] - text_start) < 1
            assert abs(summary.locator(".wb-steps-text").bounding_box()["x"] - text_start) < 1
            assert rows.locator(".m-process-icon,.m-process-status").count() == 0
        else:
            assert rows.first.locator(".m-process-icon").is_visible()
            assert rows.first.locator(".m-process-status").inner_text() == "运行完成"
        assert rows.locator(":scope[open]").count() == 0
        rows.first.locator(":scope > summary").click()
        commands = rows.first.locator(".wb-step-card")
        assert commands.count() == 18
        commands.first.locator("summary").click()
        assert commands.first.locator(".wb-step-body").inner_text() == "读取文件 1\n\nScript completed: 输出 1"
        page.evaluate("KhWorkbench.restyle()")
        assert rows.first.get_attribute("open") is not None
        assert rows.last.get_attribute("open") is None
        assert page.get_by_text("已核对版本，开始安装。", exact=True).count() == 1
        page.close()
    page = browser.new_page(viewport={"width": 370, "height": 800}, is_mobile=True, has_touch=True)
    page.route(ORIGIN + "**", serve)
    variation = """
        thread.backend = 'claude';
        thread.status = 'running';
        items.length = 0;
        add('commandExecution', 'first', {status:'failed'});
        add('commandExecution', 'retry', {status:'completed'});
        add('reasoning', '检查另一个目标');
        add('commandExecution', 'check');
        add('turnError', '异常退出');
        add('userMessage', '再试一次');
        add('plan', '', {plan:{steps:[{content:'核对产物',status:'completed'}]}});
        add('commandExecution', 'command');
        add('agentMessage', '还在检查。');
    """
    page.add_init_script(BRIDGE.replace("window.KhAndroid =", variation + "window.KhAndroid ="))
    page.goto(ORIGIN + "mobile.html")
    page.evaluate("applyWorkbenchTheme({id:'minimal', tokens:{}})")
    page.locator('[data-action=select-thread][data-id=qa-thread]').click()
    page.locator("#wb-stream .m-process").first.wait_for()
    rows = page.locator("#wb-stream .m-process")
    assert rows.count() == 3
    assert [row.get_attribute("data-status") for row in rows.all()] == ["partial", "failed", "running"]
    assert page.locator("#wb-stream .m-thought-text").inner_text() == "检查另一个目标"
    # A finished checklist of an idle conversation stays in the transcript, folded.
    assert page.locator("#wb-stream .m-task").count() == 1
    assert page.locator(".wb-task-dock .m-task").count() == 0
    assert page.locator("#wb-stream .m-task").get_attribute("open") is None
    assert page.get_by_text("还在检查。", exact=True).count() == 1
    print('PASS mobile history activity groups, inline Claude text and current checklist', flush=True)
    browser.close()
