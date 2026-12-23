"""Regression coverage for mobile floating prompts, IME resize and thread settings."""
from playwright.sync_api import expect, sync_playwright
from workbench_latest_anchor import enter, split_view, wait_until

SETTINGS = """
const underlying=window.testRequest;
const settings={
  editor:{model:'gpt-first',effort:'low'},
  reviewer:{model:'claude-opus-5-5',effort:'medium'}
};
window.fixtureSettings=settings;
window.holdEditorRead=false;
window.releaseEditorRead=null;
const catalog=[
  {id:'gpt-first',label:'GPT First',efforts:[{id:'low',label:'低'},{id:'high',label:'高'}]},
  {id:'gpt-second',label:'GPT Second',efforts:[{id:'low',label:'低'},{id:'high',label:'高'}]}
];
window.pendingSettings=[];
window.releaseSettings=()=>{
  const w=pendingSettings.shift();
  Object.assign(settings[w.id],w.body);
  w.resolve({ok:true});
};
window.testRequest=async(method,path,body)=>{
  if(path.endsWith('/settings')){
    const id=path.split('/')[3];
    if(method==='GET') {
      const snapshot={current:{...settings[id]},models:catalog,permissionModes:[]};
      if(id==='editor' && holdEditorRead) {
        holdEditorRead=false;
        return new Promise(resolve=>{releaseEditorRead=()=>resolve(snapshot)});
      }
      return snapshot;
    }
    return new Promise(resolve=>pendingSettings.push({id,body,resolve}));
  }
  return underlying(method,path,body);
};
"""

def read_position(page, selector):
    return page.locator(selector).evaluate("e=>({top:e.scrollTop,max:e.scrollHeight-e.clientHeight})")

def shrink(page, height):
    page.evaluate("h=>{document.documentElement.style.height=h+'px';window.dispatchEvent(new Event('resize'))}",height)
    page.wait_for_timeout(200)

def verify(page, skin):
    enter(page, skin, SETTINGS)
    rail=page.locator('.wb-rail')
    rail.locator('[data-action=select-group][data-id=journal]').first.click()
    stream='#wb-stream'
    field=page.locator('#wb-composer-input')
    page.locator(stream).evaluate("e=>e.scrollTop=e.scrollHeight")
    page.wait_for_timeout(100)
    field.focus()
    shrink(page,490)
    pos=read_position(page,stream)
    assert abs(pos['top']-pos['max']) < 3, (skin,'timeline keyboard',pos)
    field.fill('逐字输入测试。')
    pos=read_position(page,stream)
    assert abs(pos['top']-pos['max']) < 3, (skin,'timeline typing',pos)
    field.blur()
    shrink(page,800)
    split_view(page,skin)
    stream='.wb-split-col-stream[data-reader=editor]'
    page.locator(stream).evaluate("e=>e.scrollTop=e.scrollHeight")
    page.wait_for_timeout(100)
    page.locator('#wb-composer-input').focus()
    shrink(page,490)
    pos=read_position(page,stream)
    assert abs(pos['top']-pos['max']) < 3, (skin,'split keyboard',pos)
    page.locator(stream).dispatch_event('pointerdown',{'pointerType':'touch'})
    page.locator(stream).evaluate("e=>{e.scrollTop=25;e.dispatchEvent(new Event('scroll'))}")
    page.wait_for_timeout(100)
    page.locator('#wb-composer-input').fill('继续输入。')
    assert read_position(page,stream)['top'] < 60, (skin,'must preserve history position')
    page.locator('#wb-composer-input').blur()
    shrink(page,800)
    reader=page.locator(stream)
    anchor=reader.locator('xpath=following-sibling::*[contains(@class,"wb-latest-anchor-slot")]//button')
    if anchor.is_visible():
        color=anchor.evaluate("e=>getComputedStyle(e).backgroundColor")
        assert color.startswith('color(') or color.startswith('rgba('), (skin,'translucent anchor',color)
    print('PASS',skin,'timeline and member follow keyboard; manual history stays',flush=True)

def verify_settings(page):
    enter(page,'codex',SETTINGS)
    rail=page.locator('.wb-rail')
    rail.locator('[data-action=select-thread][data-id=editor]').first.click()
    bar=page.locator('#wb-composer-bar')
    expect(bar.locator('.wb-cbar-model-name')).to_have_text('First')
    wait_until(page,'()=>pollReady()')
    page.evaluate("holdEditorRead=true;sendEvent({type:'thread.settings',threadId:'editor',payload:{}})")
    wait_until(page,'()=>!!releaseEditorRead')
    bar.locator('[data-action=toggle-cpop]').click()
    bar.locator('[data-action=inline-set-effort][data-val=high]').click()
    wait_until(page,'()=>pendingSettings.length===1')
    expect(bar.locator('.wb-cbar-effort')).to_contain_text('高')
    page.evaluate("mobileBack()")
    rail.locator('[data-action=select-thread][data-id=reviewer]').first.click()
    expect(bar.locator('.wb-cbar-model-name')).to_contain_text('Claude · Opus 5.5')
    page.evaluate('releaseSettings()')
    page.wait_for_timeout(150)
    page.evaluate('releaseEditorRead()')
    page.wait_for_timeout(150)
    expect(bar.locator('.wb-cbar-model-name')).to_contain_text('Claude · Opus 5.5')
    page.evaluate("mobileBack()")
    rail.locator('[data-action=select-thread][data-id=editor]').first.click()
    expect(bar.locator('.wb-cbar-effort')).to_contain_text('高')
    assert page.evaluate('fixtureSettings.reviewer.model') == 'claude-opus-5-5'
    assert page.evaluate('fixtureSettings.reviewer.effort') == 'medium'
    print('PASS thread settings stay isolated across an in-flight change',flush=True)

def verify_native_settings_entry(page):
    enter(page,'codex',SETTINGS)
    page.evaluate("KhAndroid.openSettings=id=>{window.nativeSettingsTarget=id}")
    page.locator('.wb-rail [data-action=select-group][data-id=journal]').first.click()
    page.locator('[data-action=toggle-topo]').first.click()
    page.locator('[data-action=open-member-settings][data-thread-id=editor]').first.click()
    form=page.locator('#wb-form-member-settings')
    expect(form).to_be_visible()
    expect(form.locator('#wb-ms-role')).to_be_visible()
    form.get_by_role('button',name='模型、思考强度与权限').click()
    assert page.evaluate('nativeSettingsTarget') == 'editor'
    assert page.evaluate('pendingSettings.length') == 0
    print('PASS native settings targets the chosen member and keeps role editing',flush=True)

if __name__=='__main__':
    with sync_playwright() as p:
        browser=p.chromium.launch(channel='msedge',args=['--disable-gpu'])
        for skin in ('minimal','codex','wechat'):
            page=browser.new_page(viewport={'width':360,'height':800},is_mobile=True,has_touch=True)
            verify(page,skin)
            page.close()
        page=browser.new_page(viewport={'width':360,'height':800},is_mobile=True,has_touch=True)
        verify_settings(page)
        page.close()
        page=browser.new_page(viewport={'width':360,'height':800},is_mobile=True,has_touch=True)
        verify_native_settings_entry(page)
        page.close()
        browser.close()
