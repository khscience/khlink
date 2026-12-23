"""Exercise the conversation chrome through the mobile workbench's ordinary thread entry."""
from pathlib import Path
from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[2]
ORIGIN = "https://workbench.khlink.invalid/"
FIXTURE = (ROOT / "android/app/src/androidTest/assets/workbench-thread-fixture.js").read_text(encoding="utf8")

def theme_tokens(skin='codex'):
    # Read the actual Android theme and its bridge mapping so preview colors follow the app.
    import re
    native = ROOT / "android/app/src/main/java/vip/fengzhu/bridge"
    skins = (native / "KhLinkSkin.kt").read_text(encoding="utf8")
    bridge = (native / "MobileWorkbenchScreen.kt").read_text(encoding="utf8")
    palette = {}
    theme_names = {'minimal':['minimalPalette'], 'codex':['minimalPalette','codexPalette'], 'wechat':['wechatPalette']}
    for name in ['sandPalette', *theme_names[skin]]:
        section = skins.split("val "+name+" =", 1)[1].split("\n    )", 1)[0]
        palette.update(re.findall(r"(\w+)\s*=\s*Color\(0xFF([\dA-Fa-f]{6})\)", section))
    return {k: "#"+palette[v] for k,v in re.findall(r'put\("(--[\w-]+)", (\w+)\.cssHex\(\)\)', bridge) if v in palette}

def open_sample(page):
    page.evaluate("tokens=>applyWorkbenchTheme({id:'codex',tokens})", theme_tokens())
    page.locator('[data-action=select-thread][data-id=sample]').first.click()
    expect(page.locator('.m-foot.has-usage .m-usage')).to_have_text(page.evaluate("usageLabel"))
    expect(page.locator('.wb-cbar-model-name')).to_have_text("6.2 Astra")
    page.locator('#wb-stream').evaluate('s=>s.scrollTop=s.scrollHeight')

def verify(page):
    rows = page.locator('#wb-stream .m-process')
    expect(rows).to_have_count(2)
    expect(rows.first.locator('summary').first).to_contain_text('执行过程 · 18 条命令')
    expect(rows.last.locator('summary').first).to_contain_text('执行过程 · 8 条命令')
    expect(page.locator('#mobile-back .m-ico-folder')).to_be_visible()
    expect(page.locator('#mobile-head-dot')).to_have_attribute('aria-label','电脑在线')
    expect(page.locator('#wb-composer-bar .wb-cbar-effort')).to_have_text('· 超高')
    expect(page.locator('.wb-cbar-perm')).to_have_count(0)
    body = page.locator('#wb-composer-input')
    assert body.evaluate('e=>e.clientHeight') <= 51
    card = page.locator('.wb-composer-box').bounding_box()
    assert 94 <= card['height'] <= 105, card
    row = rows.first.bounding_box()
    assert row and row['x'] == 28, row
    assert not page.locator('.wb-cbar-model-name').evaluate('e=>e.scrollWidth>e.clientWidth')
    assert page.evaluate("railCalls.some(([agent])=>agent==='codex')")
    page.locator('#mobile-more').click()
    page.locator('[data-detail-act=permissions]').click()
    page.locator('#mobile-sheet-root [data-choice="0"]').click()
    expect(page.locator('#mobile-toast')).to_have_text('已更新对话设置')
    assert page.evaluate("qaSettings.current.permissionMode")=='default'
    body.fill("一个很长的草稿\n"*8)
    assert body.evaluate('e=>e.clientHeight') >= 100
    body.fill('')
    page.locator('#mobile-back').click()
    expect(page.locator('[data-action=select-thread][data-id=sample]').first).to_be_visible()

def main():
    def serve(route):
        name = route.request.url.removeprefix(ORIGIN)
        for path in [ROOT/'android/app/src/main/assets/workbench'/name, ROOT/'kh-link-desktop/src'/name]:
            if path.is_file():
                route.fulfill(path=path)
                return
        route.abort()
    with sync_playwright() as pw:
        browser = pw.chromium.launch(channel="msedge")
        for width in (305,360):
            page = browser.new_page(viewport={'width':width,'height':735},is_mobile=True,has_touch=True)
            page.route(ORIGIN+'**',serve)
            page.add_init_script(FIXTURE)
            page.goto(ORIGIN+'mobile.html')
            open_sample(page)
            verify(page)
            page.close()
        browser.close()
    print('PASS thread chrome at 305/360 CSS pixels, usage, permissions and growing input')
if __name__=='__main__':
    main()
