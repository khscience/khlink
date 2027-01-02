"""Finished, unseen conversations: this page and the app's own lists share one record."""

from pathlib import Path
from playwright.sync_api import sync_playwright
from workbench_latest_anchor import wait_until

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
const now = Date.now();
const threads = Array.from({length: 6}, (_, i) => ({id:'t' + i, backend:'claude', title:'对话 ' + i,
  status: i === 3 ? 'running' : 'completed', updatedAt: now - (i < 2 ? 60000 : i * 3600000)}));
const members = [{threadId:'t0', backend:'claude', name:'甲', status:'completed'}, {threadId:'t1', backend:'claude', name:'乙', status:'completed'}];
const groups = [{id:'g1', name:'一起看看', members, updatedAt: 1}];
window.viewed = [];
window.KhAndroid = {
  workbenchScope: () => 'qa', peekRead: () => null,
  setViewedThreads: json => viewed.push(JSON.parse(json)),
  send(id, method, route) {
    if (route.includes('/events?')) return;
    const answer = value => queueMicrotask(() => acceptWorkbench(id, true, JSON.stringify({value})));
    if (route === '/workbench/bootstrap') return answer({groups, threads, prefs:{}, seq:1});
    if (route.includes('/timeline?')) return answer({members, entries:[], hasMore:false});
    if (route.includes('/items?')) return answer({items:[{id:'a', order:1, createdAt:1, type:'agentMessage', text:'好了'}], hasMore:false});
    answer({});
  }};
"""

with sync_playwright() as p:
    browser = p.chromium.launch(channel="msedge")
    page = browser.new_page(viewport={"width": 400, "height": 860})
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.route("**/*", serve)
    page.add_init_script(BRIDGE)
    page.goto(ORIGIN + "mobile.html")
    page.wait_for_selector('[data-action="select-thread"][data-id="t0"]')
    dots = """() => Object.fromEntries([...document.querySelectorAll('.wb-thread-row[data-id]')].map(r =>
      [r.dataset.id, r.querySelector('.wb-pulse-dot')?.className.replace('wb-pulse-dot ', '') || '']))"""

    # The app says which ones are unseen: also an old one, not the seen recent one, and running wins.
    page.evaluate("KhWorkbench.setFinishedThreads(['t0', 't3', 't5'])")
    page.wait_for_timeout(150)
    assert page.evaluate(dots) == {"t0": "done", "t1": "", "t2": "", "t3": "running", "t4": "", "t5": "done"}, page.evaluate(dots)
    assert page.evaluate("viewed") == []

    # Opening one here tells the app; the app then takes it off the list.
    page.click('[data-action="select-thread"][data-id="t5"]')
    wait_until(page, "()=>viewed.length > 0")
    assert page.evaluate("viewed") == [["t5"]]
    page.evaluate("KhWorkbench.setFinishedThreads(['t0', 't3'])")
    page.evaluate("mobileBack()")
    page.wait_for_timeout(200)
    assert page.evaluate(dots)["t5"] == "" and page.evaluate(dots)["t0"] == "done"

    # A group in member pages reports only the member on screen.
    page.click('[data-id="g1"]')
    wait_until(page, "()=>viewed.length > 1")
    assert page.evaluate("viewed.at(-1)") == ["t0", "t1"], "the shared timeline shows both"
    page.click('#mobile-group-layout [data-mode=split]')
    wait_until(page, "()=>viewed.at(-1).join() === 't0'")
    page.evaluate("(() => { const g = document.querySelector('.wb-split-grid'); g.scrollLeft = g.clientWidth; })()")
    wait_until(page, "()=>viewed.at(-1).join() === 't1'")
    assert not errors, errors
    browser.close()
print("finished unseen: ok")
