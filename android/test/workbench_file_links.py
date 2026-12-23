"""Check Markdown link clicks all the way to the mobile workbench's native bridge."""
from playwright.sync_api import expect, sync_playwright
from workbench_list_search import ORIGIN, serve


ARTIFACTS = {
    "下载 APK": "khLink-0.3.38-433-workbench.apk",
    "查看右上角加号": "khLink-0.3.38-phone-toolbar.png",
    "查看居中浮窗": "khLink-0.3.38-phone-codex.png",
}
DIRECTORY = "I:/work/fengzhu-agent-bridge/releases/local-trials/"
EXTERNAL = "https://example.org/result.png"

FIXTURE = """
const members = ['build','review'].map(name => ({
  threadId:name, backend:'codex', role:name, cwd:'I:/projects/'+name, status:'idle'
}));
const threads = members.map(m => ({ ...m, id:m.threadId, title:m.role }));
const group = {id:'qa',name:'协作验收',mode:'teamwork',members};
const replies = members.map((m,i) => ({
  id:m.threadId+':r', kind:'agent', threadId:m.threadId, role:m.role, backend:m.backend,
  text:window.directoryExamples+' [成员结果](out/result.png)', at:i+1, order:i
}));
window.bridgeCalls = [];
window.KhAndroid = {
  openFile:(path, threadId) => bridgeCalls.push(['file',path,threadId]),
  openUrl:url => bridgeCalls.push(['web',url]),
  send(id,method,path,body) {
    if (path.includes('/events?')) return;
    let value = {};
    if (path.endsWith('/bootstrap')) value = {threads,groups:[group],seq:1};
    if (path.endsWith('/groups')) value = {groups:[group]};
    if (path.includes('/timeline?')) value = {group,members,entries:replies};
    if (path.includes('/items?')) value = {items:[{id:'r',type:'agentMessage',text:window.report,order:0,createdAt:1}]};
    queueMicrotask(() => acceptWorkbench(id,true,JSON.stringify({value})));
  }
};
"""


def main():
    import json
    directories = [
        r"J:\khData", "J:/", "out/images/", "/home/kh/.git", "J:/data/build.2",
        r"J:\with.dot\thisFolder", "claude/market-one-line-board", "claude/release.v2",
        "build/cache.work", "/Users/kh/Apps/MyApp.app", "project/Hello.xcodeproj",
    ]
    examples = " · ".join(f"`{path}`" for path in directories)
    examples += r" · [数据目录](<J:\khData>) · [编码目录](file:///J:/kh%44ata) · [配图目录](out/images/)"
    report = " · ".join(f"[{label}]({DIRECTORY}{name})" for label, name in ARTIFACTS.items())
    report += f" · [官网图片]({EXTERNAL}) · {examples} · `out/Makefile` · `out/.env` · `J:\\src\\main.js:12` · `out/报告.pdf` · `out/Beta.APK`"
    codex_excel_path = "I:/qmt5/code/research/布鲁斯策略收益与回撤.xlsx"
    report += f'\n\n:codex-file-citation{{path="{codex_excel_path}" artifact_kind="workbook" purpose="output"}}'

    def check_directories(message):
        for path in directories:
            expect(message.get_by_text(path, exact=True)).to_be_visible()
            expect(message.get_by_role("button", name=path, exact=True)).to_have_count(0)
        for label in ("数据目录", "编码目录", "配图目录"):
            expect(message).to_contain_text(label)
            expect(message.get_by_role("button", name=label)).to_have_count(0)

    with sync_playwright() as playwright:
        browser = playwright.chromium.launch(channel="msedge")
        page = browser.new_page(viewport={"width": 360, "height": 740}, is_mobile=True, has_touch=True)
        page.route(ORIGIN + "**", serve)
        page.add_init_script("window.report=" + json.dumps(report) + ";window.directoryExamples=" + json.dumps(examples) + ";" + FIXTURE)
        page.goto(ORIGIN + "mobile.html")
        page.evaluate("applyWorkbenchTheme({id:'codex',tokens:{}})")
        page.locator('[data-action=select-thread][data-id=build]').first.click()
        message = page.locator("article[data-source-thread=build]").filter(has_text="数据目录")
        check_directories(message)
        for path in ("out/Makefile", "out/.env", r"J:\src\main.js:12", "out/报告.pdf", "out/Beta.APK"):
            expect(message.get_by_role("button", name=path, exact=True)).to_be_visible()
        for label in ARTIFACTS:
            page.get_by_role("button", name=label, exact=True).click()
        excel_card = message.locator(".wb-file-card.is-excel")
        expect(excel_card).to_be_visible()
        expect(excel_card).to_contain_text("布鲁斯策略收益与回撤.xlsx")
        expect(excel_card).to_contain_text("Excel")
        excel_card.click()
        page.get_by_role("link", name="官网图片").click()
        expected = [["file", DIRECTORY + name, "build"] for name in ARTIFACTS.values()] + [["file", codex_excel_path, "build"]]
        assert page.evaluate("bridgeCalls") == expected + [["web", EXTERNAL]]

        page.locator("#mobile-back").click()
        page.locator('[data-action=select-group][data-id=qa]').first.click()
        for member in ("build", "review"):
            message = page.locator(f'article[data-source-thread="{member}"]').filter(has_text="数据目录")
            check_directories(message)
            link = message.get_by_role("button", name="成员结果")
            expect(link).to_be_visible()
            link.click()
            assert page.evaluate("bridgeCalls.at(-1)") == ["file", f"I:/projects/{member}/out/result.png", member]
        browser.close()
    print("PASS mobile workbench file and web links, including per-member project resolution")


if __name__ == "__main__":
    main()
