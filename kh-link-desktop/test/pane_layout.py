"""Exercise member-window positioning using real pointer gestures, keys and local storage."""
from pathlib import Path
from itertools import combinations
import re

from playwright.sync_api import expect, sync_playwright


ROOT = Path(__file__).resolve().parents[1]
PAGE = """<!doctype html><style>
* {box-sizing:border-box} body {margin:0}
#board {position:relative; height:700px; width:100%; overflow:auto; overflow-anchor:none}
.wb-split-col {position:absolute; display:flex; flex-direction:column; border:1px solid #ccc; background:white}
[data-pane-drag] {height:40px; touch-action:none}
[data-pane-resize] {position:absolute; right:0; bottom:0; width:24px; height:24px; touch-action:none}
</style><div id=board></div>
<script>function add(id) {
  const pane=document.createElement('section'); pane.className='wb-split-col'; pane.dataset.sourceThread=id;
  pane.innerHTML='<header data-pane-drag>'+id+' <button>设置</button></header><textarea></textarea><button data-pane-resize>↘</button>';
  board.appendChild(pane);
}for(const id of ['a','b','c','d'])add(id);</script>"""


def rects(page):
    return page.locator('.wb-split-col').evaluate_all(
        "(panes)=>Object.fromEntries(panes.map(p=>[p.dataset.sourceThread,[p.offsetLeft,p.offsetTop,p.offsetWidth,p.offsetHeight]]))"
    )


def drag(page, selector, dx, dy, *, cancel=False):
    box = page.locator(selector).bounding_box()
    x, y = box["x"] + box["width"] / 2, box["y"] + box["height"] / 2
    page.mouse.move(x, y)
    page.mouse.down()
    page.mouse.move(x + dx, y + dy, steps=6)
    captured = page.locator('#board').evaluate("el=>[el.hasAttribute('data-snap-x'),el.hasAttribute('data-snap-y')]")
    if cancel:
        page.keyboard.press("Escape")
    page.mouse.up()
    return captured


def overlaps(a, b):
    x, y, w, h = a
    bx, by, bw, bh = b
    return x < bx + bw and bx < x + w and y < by + bh and by < y + h


def size(page, key, width, height):
    page.evaluate('([key,w,h])=>{board.style.width=w+"px";board.style.height=h+"px";KhPaneLayout.mount(board,key)}',
                  [key, width, height])


def responsive_layout(page):
    page.reload()
    page.add_script_tag(path=str(ROOT / 'src/pane-layout.js'))
    key = 'account-a/responsive'
    page.evaluate("add('e')")
    size(page, key, 1300, 700)
    handle = page.locator('[data-source-thread=a] [data-pane-resize]')
    handle.press('ArrowLeft')
    large = rects(page)
    size(page, key, 940, 315)
    small = rects(page)
    assert not any(overlaps(a,b) for a,b in combinations(small.values(), 2))
    handle.press('ArrowLeft')
    small_edited = rects(page)
    assert small_edited['a'][2] < small['a'][2]
    size(page, key, 1300, 700)
    assert rects(page) == large
    page.evaluate("KhPaneLayout.unmount();KhPaneLayout.mount(board,'another group')")
    size(page, key, 940, 315)
    assert rects(page) == small_edited
    page.evaluate("add('f');KhPaneLayout.mount(board,'account-a/responsive')")
    with_member = rects(page)
    assert not any(overlaps(a,b) for a,b in combinations(with_member.values(), 2))
    page.evaluate("KhPaneLayout.focus(board,'f')")
    assert page.locator('#board').evaluate('el=>el.scrollTop') > 0
    page.evaluate("board.lastElementChild.remove();KhPaneLayout.mount(board,'account-a/responsive')")
    assert rects(page) == small_edited
    size(page, key, 1300, 700)
    assert rects(page) == large

    # Keep a deliberately layered pair. Ignore a 2px post-rounding intersection;
    # a new intersection of 3px is sufficient to switch to this size's tiles.
    page.evaluate("KhPaneLayout.unmount();board.replaceChildren();add('a');add('b');board.scrollTop=0")
    for key, right_x, expected_x in [('layered',300,240), ('rounding',405,324), ('collision',404,405)]:
        page.evaluate('''([key,x])=>localStorage.setItem('khlink:desktop:member-layout:v1:'+key,
          JSON.stringify({width:1000,height:600,frames:{a:{x:10,y:30,w:316,h:270,z:1},b:{x,y:30,w:316,h:270,z:2}}}))''',
                      [key,right_x])
        size(page, key, 800, 600)
        positions = rects(page)
        assert positions['b'][0] == expected_x, (key, positions)
        assert overlaps(positions['a'],positions['b']) == (key != 'collision')


with sync_playwright() as playwright:
    # Prefer Playwright's matched engine where present, otherwise use the installed desktop browser.
    bundled = Path(playwright.chromium.executable_path).is_file()
    browser = playwright.chromium.launch(channel=None if bundled else 'msedge')
    page = browser.new_page(viewport={"width": 1340, "height": 760})
    page.route("http://layout.local/", lambda route: route.fulfill(content_type="text/html", body=PAGE))
    page.goto("http://layout.local/")
    page.add_script_tag(path=str(ROOT / 'src/pane-layout.js'))
    page.evaluate("KhPaneLayout.mount(board,'account-a/group')")
    first = rects(page)
    assert len(first) == 4 and first["a"][0] == first["c"][0] and first["a"][1] < first["c"][1]
    assert first["b"][0] == first["a"][0] + first["a"][2] + 10, first
    a = '[data-source-thread=a]'
    drag(page, a + ' [data-pane-drag] button', 48, 42)
    assert rects(page) == first
    drag(page, a + ' [data-pane-resize]', -80, -44)
    smaller = rects(page)["a"]
    assert smaller[2:] == [first["a"][2] - 80, first["a"][3] - 44], smaller
    assert drag(page, a + ' [data-pane-drag]', 76, 39) == [True, True]
    snapped = rects(page)["a"]
    assert snapped[0] + snapped[2] + 10 == first["b"][0]
    assert snapped[1] + snapped[3] + 10 == first["c"][1]
    drag(page, a + ' [data-pane-drag]', 50, 42, cancel=True)
    assert rects(page)["a"] == snapped
    page.locator(a + ' [data-pane-drag]').press("ArrowLeft")
    moved = rects(page)["a"]
    assert moved[0] == snapped[0] - 24, moved
    page.locator(a + ' [data-pane-resize]').press("Shift+ArrowLeft")
    customized = rects(page)
    assert customized["a"][2] == moved[2] - 64
    page.evaluate("KhPaneLayout.mount(board,'account-b/group')")
    assert rects(page) == first
    page.evaluate("KhPaneLayout.mount(board,'account-a/group')")
    assert rects(page) == customized
    page.reload()
    page.add_script_tag(path=str(ROOT / 'src/pane-layout.js'))
    page.evaluate("KhPaneLayout.mount(board,'account-a/group');add('e');KhPaneLayout.mount(board,'account-a/group')")
    enlarged = rects(page)
    assert all(enlarged[k] == r for k, r in customized.items())
    ex, ey, ew, eh = enlarged['e']
    assert all(ex + ew <= x or x+w <= ex or ey + eh <= y or y+h <= ey for x,y,w,h in customized.values())
    page.evaluate("KhPaneLayout.focus(board,'e')")
    assert page.locator('#board').evaluate('el=>el.scrollTop') > 0
    page.set_viewport_size({"width": 520, "height": 760})
    expect(page.locator('#board')).to_have_class('wb-pane-board is-narrow')
    narrow = rects(page)
    assert len(set(r[0] for r in narrow.values())) == 1
    assert len(set(r[1] for r in narrow.values())) == 5
    assert page.locator(a + ' [data-pane-drag]').get_attribute('tabindex') == '-1'
    page.set_viewport_size({"width": 1340, "height": 760})
    expect(page.locator('#board')).to_have_class('wb-pane-board')
    assert rects(page)['a'] == customized['a']
    page.evaluate("document.querySelector('[data-source-thread=e]').remove();KhPaneLayout.reset(board)")
    assert rects(page) == first
    # Membership can change with a connector refresh while the board still owns mouse capture.
    def hold_a():
        title = page.locator(a + ' [data-pane-drag]').bounding_box()
        x, y = title['x'] + title['width'] / 2, title['y'] + title['height'] / 2
        page.mouse.move(x, y)
        page.mouse.down()
        page.mouse.move(x + 34, y + 16, steps=2)

    hold_a()
    page.evaluate("add('e');KhPaneLayout.mount(board,'account-a/group')")
    page.mouse.up()
    assert rects(page)['e'][2] >= 316
    hold_a()
    page.evaluate("document.querySelector('[data-source-thread=a]').remove();KhPaneLayout.mount(board,'account-a/group')")
    expect(page.locator('#board')).not_to_have_class(re.compile('is-positioning'))
    page.mouse.up()
    before = rects(page)['b']
    page.locator('[data-source-thread=b] [data-pane-resize]').press('ArrowLeft')
    assert rects(page)['b'][2] < before[2]
    responsive_layout(page)
    print('PASS resized saved layout, independent small/large edits, membership, scroll, custom overlap and rounding boundary', flush=True)
    page.close()
    browser.close()
    print("PASS tiling, child controls, snapping, cancel, resize, keyboard, group isolation, restore, new member, focus, narrow layout and reset")
