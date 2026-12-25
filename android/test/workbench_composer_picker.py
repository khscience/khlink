"""Phone composer regression: short editing area and dismissing a picker with a draft."""
from base64 import b64decode
from pathlib import Path

from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[2]
ORIGIN = "https://workbench.khlink.invalid/"
THREAD = (ROOT / "android/app/src/androidTest/assets/workbench-thread-fixture.js").read_text(encoding="utf8")

BRIDGE = """
thread.status='running';
const members=['设计','实现','复核'].map((role,i)=>({threadId:'member-'+i,role,backend:'codex',title:role,status:'idle'}));
const group={id:'team',name:'工作小组',mode:'free',members};
qaSettings.models.unshift(...Array.from({length:20},(_,i)=>({id:'m'+i,label:'模型 '+i,efforts:[]})));
window.testSends=[];
const read=KhAndroid.send.bind(KhAndroid);
KhAndroid.send=(id,method,path,data)=>{
  let value;
  if(path.endsWith('/bootstrap')) value={threads:[thread],groups:[group],seq:1};
  else if(path.endsWith('/groups')) value={groups:[group]};
  else if(path.includes('/timeline?')) value={group,members,entries:[{kind:'agent',id:'r',threadId:'member-1',at:1,role:'实现',text:'我来核对。'}]};
  else if(path.endsWith('/attachments')) {
    window.finishUpload=()=>acceptWorkbench(id,true,JSON.stringify({value:{kind:'image',path:'fixture/photo.png',mimeType:'image/png'}}));
    return;
  }
  else if(path.endsWith('/send')) {
    const payload=JSON.parse(data);
    testSends.push(payload);
    value={results:payload.targetThreadIds.map(threadId=>({threadId,role:'实现',ok:true}))};
  }
  else return read(id,method,path,data);
  queueMicrotask(()=>acceptWorkbench(id,true,JSON.stringify({value})));
};
"""

def serve(route):
    name = route.request.url.removeprefix(ORIGIN)
    for directory in ("android/app/src/main/assets/workbench", "kh-link-desktop/src"):
        file = ROOT / directory / name
        if file.is_file():
            route.fulfill(path=file)
            return
    route.abort()

def verify_short_editor(page):
    editor = page.locator("#wb-composer-input")
    draft = "\n".join("草稿第"+str(i)+"行" for i in range(5))
    editor.fill(draft)
    page.set_viewport_size({"width":305, "height":310})
    # The phone measures the WebView below the keyboard and resets root height.
    page.evaluate("document.documentElement.style.height='310px'")
    assert editor.bounding_box()["height"] <= 70
    assert page.locator("#wb-stream").bounding_box()["height"] >= 72
    assert editor.evaluate("e=>getComputedStyle(e).overflowY==='auto' && e.scrollHeight>e.clientHeight")
    editor.evaluate("e=>e.scrollTop=e.scrollHeight")
    assert editor.evaluate("e=>e.scrollTop>0")
    expect(editor).to_have_value(draft)
    page.set_viewport_size({"width":305, "height":710})
    page.evaluate("document.documentElement.style.height='710px'")
    assert editor.bounding_box()["height"] >= 100

def verify_pickers(page, skin):
    trigger = page.locator('[data-pop=model]')
    if skin == "wechat":
        # The chat theme shows the model once its title is tapped.
        page.locator('.mobile-head-center').click()
    trigger.click()
    current = page.locator('.wb-cpop-list .is-active')
    expect(current).to_be_focused()
    view = current.locator('..').bounding_box()
    row = current.bounding_box()
    assert row["y"] >= view["y"]-1 and row["y"]+row["height"] <= view["y"]+view["height"]+1
    page.evaluate("mobileBack()")
    expect(trigger).to_be_focused()
    page.evaluate("mobileBack()")
    page.locator('[data-action=select-group][data-id=team]').first.click()
    editor = page.locator("#wb-composer-input")
    editor.fill("这条草稿还没决定发给谁")
    send = page.locator('[data-action=send-group]').bounding_box()
    page.locator('[data-pop=targets]').click()
    expect(page.locator('.m-target-pop')).to_be_visible()
    if skin == "wechat":
        # This theme's picker covers the send position, so dismiss above the panel.
        x,y = 6, page.locator('.m-target-pop').bounding_box()["y"] - 8
    else:
        x,y = send["x"]+send["width"]/2, send["y"]+send["height"]/2
    assert page.evaluate('p=>document.elementFromPoint(...p).dataset.action',[x,y])=='close-cpop'
    page.touchscreen.tap(x,y)
    expect(page.locator('.m-target-pop')).to_have_count(0)
    expect(editor).to_have_value("这条草稿还没决定发给谁")
    assert page.evaluate("testSends.length")==0

def verify_ime_picker(page):
    editor = page.locator('#wb-composer-input')
    picker = page.locator('[data-pop=targets]')
    member = page.locator('.m-target-pop [data-target=member-1]')
    editor.fill('输入法还开着')
    page.set_viewport_size({'width':305,'height':286})
    page.evaluate("document.documentElement.style.height='286px'")
    picker.tap()
    expect(editor).to_be_focused()
    member.scroll_into_view_if_needed()
    box = member.bounding_box()
    point = [box['x'] + box['width']/2, box['y'] + box['height']/2]
    hit = 'xy => document.elementFromPoint(...xy)?.closest("[data-target]")?.dataset.target'
    assert page.evaluate(hit, point) == 'member-1'
    # Android can restore the full viewport in one frame between two taps.
    page.set_viewport_size({'width':305,'height':561})
    page.evaluate("document.documentElement.style.height='561px'")
    assert abs(member.bounding_box()['y'] - box['y']) < 1
    assert page.evaluate(hit, point) == 'member-1'
    page.touchscreen.tap(*point)
    expect(picker).to_have_attribute('aria-label','发给 实现，选择收件人和附带内容')
    expect(editor).to_have_value('输入法还开着')
    page.evaluate('mobileBack()')
    expect(picker).to_be_focused()
    picker.press('Enter')
    expect(member).to_be_focused()
    member.press('Enter')
    expect(member).to_be_focused()
    page.evaluate('mobileBack()')
    expect(editor).to_have_value('')
    assert page.evaluate('testSends.length') == 0
    # Leave no draft for verify_target_drafts' first assignment to 实现.
    picker.click()
    member.click()
    page.evaluate('mobileBack()')
    editor.fill('')
    picker.click()
    member.click()
    page.evaluate('mobileBack()')
    page.set_viewport_size({'width':305,'height':710})
    page.evaluate("document.documentElement.style.height='710px'")

def verify_target_drafts(page):
    editor = page.locator('#wb-composer-input')
    picker = page.locator('[data-pop=targets]')
    member = page.locator('.m-target-pop [data-target=member-1]')
    draft = '\n'.join('第'+str(i)+'行' for i in range(8))
    editor.fill(draft)
    page.evaluate("""() => {
      const read = FileReader.prototype.readAsDataURL;
      FileReader.prototype.readAsDataURL = function(file) {
        FileReader.prototype.readAsDataURL = read;
        window.finishFileRead = () => read.call(this, file);
      };
    }""")
    page.locator('#wb-attach-input').set_input_files({
        'name':'photo.png', 'mimeType':'image/png',
        'buffer':b64decode('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+pgrsAAAAASUVORK5CYII='),
    })
    expect(page.locator('#wb-attach-chips')).to_contain_text('photo.png')
    picker.click()
    member.click()
    expect(editor).to_have_value(draft)
    expect(picker).to_have_attribute('aria-label','发给 实现，选择收件人和附带内容')
    page.evaluate('mobileBack()')
    page.evaluate('mobileBack()')
    page.locator('[data-action=select-group][data-id=team]').first.click()
    expect(editor).to_have_value(draft)
    expect(picker).to_have_attribute('aria-label','发给 实现，选择收件人和附带内容')
    expect(page.locator('#wb-attach-chips')).to_contain_text('photo.png')
    page.evaluate('finishFileRead()')
    expect(page.locator('#wb-attach-chips img[alt="photo.png"]')).to_be_visible()
    page.wait_for_function("document.querySelector('#wb-attach-chips img')?.naturalWidth === 1")
    page.locator('[data-action=send-group]').click()
    expect(editor).to_have_value('')
    assert page.evaluate('testSends.length') == 0
    page.wait_for_function('typeof finishUpload === "function"')
    page.evaluate('finishUpload()')
    page.wait_for_function('testSends.length === 1')
    [sent] = page.evaluate('testSends')
    assert sent['targetThreadIds'] == ['member-1'] and sent['text'] == draft
    assert [f['path'] for f in sent['attachments']] == ['fixture/photo.png']

    editor.fill('实现原有草稿')
    picker.click()
    member.click()
    expect(editor).to_have_value('')
    expect(page.locator('#wb-attach-chips [data-action=remove-attachment]')).to_have_count(0)
    page.evaluate('mobileBack()')
    editor.fill('另一个未分配的需求')
    picker.click()
    member.click()
    expect(editor).to_have_value('实现原有草稿')
    # Each recipient selection is an independent draft, including multi-select.
    second = page.locator('.m-target-pop [data-target=member-0]')
    second.click()
    expect(editor).to_have_value('')
    second.click()
    expect(editor).to_have_value('实现原有草稿')
    member.click()
    expect(editor).to_have_value('另一个未分配的需求')
    assert page.evaluate('testSends.length') == 1
    page.evaluate('mobileBack()')

if __name__ == "__main__":
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch(channel="msedge")
        for skin in ("codex","minimal","wechat"):
            page = browser.new_page(viewport={"width":305,"height":710},is_mobile=True,has_touch=True)
            page.route(ORIGIN+"**",serve)
            page.add_init_script(THREAD+BRIDGE)
            page.goto(ORIGIN+'mobile.html')
            page.evaluate('id=>applyWorkbenchTheme({id,tokens:{}})',skin)
            page.locator('[data-action=select-thread][data-id=sample]').first.click()
            verify_short_editor(page)
            verify_pickers(page,skin)
            verify_ime_picker(page)
            verify_target_drafts(page)
            page.close()
            print(skin, 'PASS')
        browser.close()

