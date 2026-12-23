"""Current per-member settings remain visible without delaying group loading."""
from playwright.sync_api import expect, sync_playwright
from workbench_floating_input import SETTINGS
from workbench_latest_anchor import enter, split_view, wait_until

FIXTURE = SETTINGS + """
members[0].model='old-editor'; members[1].model='old-reviewer'; members[1].driverMode='background';
threads.push({id:'hermes',title:'Hermes',backend:'hermes',status:'idle',updatedAt:Date.now()});
members.push({threadId:'hermes',backend:'hermes',role:'研究',model:'old-hermes'});
items.hermes=[];
threads.push({id:'pi',title:'Pi',backend:'pi',status:'idle',updatedAt:Date.now()});
members.push({threadId:'pi',backend:'pi',role:'记录',model:'old-pi'});
items.pi=[];
threads.push({id:'neon',title:'反重力',backend:'antigravity',status:'idle',updatedAt:Date.now()});
members.push({threadId:'neon',backend:'antigravity',role:'构建'});
items.neon=[];
window.reads=[];
const previousRequest=window.testRequest;
window.testRequest=async(method,path,body)=>{
  if(method==='GET' && path.endsWith('/settings')) {
    const id=path.split('/')[3];
    reads.push(id);
    if(id==='hermes') return {backend:'hermes',current:{model:'custom/sonnet'},
      models:[{id:'custom/sonnet',label:'Sonnet',efforts:[]}],permissionModes:[]};
    if(id==='reviewer') return {backend:'claude',current:{model:'default',effectiveModel:'claude-opus-5-5',effort:'medium'},
      models:[],permissionModes:[]};
    if(id==='neon') return {backend:'antigravity',current:{model:'antigravity/Gemini 4 Neon',effort:'High'},
      models:[{id:'antigravity/Gemini 4 Neon',label:'Gemini 4 Neon High',efforts:[{id:'High',label:'High'}]}],permissionModes:[]};
  }
  return previousRequest(method,path,body);
};
"""


def verify(page, skin):
    enter(page, skin, FIXTURE)
    if skin != 'desktop':
        page.evaluate("KhAndroid.openSettings=id=>{window.nativeSettingsTarget=id}")
    page.locator('.wb-rail [data-action=select-group][data-id=journal]').first.click()
    page.locator('.wb-team-switch').click()
    editor=page.locator('[data-wb-member-settings=editor][data-wb-member-settings-kind=model]')
    reviewer=page.locator('[data-wb-member-settings=reviewer][data-wb-member-settings-kind=model]')
    expect(editor).to_have_text(' · gpt-first')
    expect(reviewer).to_have_text(' · claude-opus-5-5')
    assert 'hermes' not in page.evaluate('reads'), (skin, 'Hermes was opened just to display a label')
    assert 'pi' not in page.evaluate('reads'), (skin, 'Pi was opened just to display a label')
    wait_until(page, '()=>pollReady()')
    page.evaluate("fixtureSettings.editor.model='gpt-second';sendEvent({type:'thread.settings',threadId:'editor',payload:{}})")
    expect(editor).to_have_text(' · gpt-second')
    expect(reviewer).to_have_text(' · claude-opus-5-5')
    page.locator('[data-action=open-member-settings][data-thread-id=hermes]').first.click()
    form=page.locator('#wb-form-member-settings')
    expect(form).to_be_visible()
    if skin == 'desktop':
        expect(form.locator('#wb-ms-model')).to_have_value('custom/sonnet')
        assert form.locator('#wb-ms-effort').count()==0
        assert form.locator('#wb-ms-perm').count()==0
    else:
        form.get_by_role('button',name='模型、思考强度与权限').click()
        assert page.evaluate('nativeSettingsTarget')=='hermes'
    print('PASS',skin,'current labels, isolated updates, Hermes settings entry',flush=True)


def verify_delayed_read(page):
    enter(page, 'minimal', FIXTURE)
    page.evaluate('holdEditorRead=true')
    page.locator('.wb-rail [data-action=select-group][data-id=journal]').first.click()
    page.locator('[data-action=toggle-topo]').first.click()
    wait_until(page, '()=>!!releaseEditorRead')
    expect(page.locator('#wb-composer-input')).to_be_visible()
    expect(page.locator('[data-wb-member-settings=reviewer][data-wb-member-settings-kind=model]')).to_have_text(' · claude-opus-5-5')
    page.evaluate('releaseEditorRead()')
    expect(page.locator('[data-wb-member-settings=editor][data-wb-member-settings-kind=model]')).to_have_text(' · gpt-first')
    wait_until(page, '()=>pollReady()')
    before = page.evaluate("reads.filter(id=>id==='reviewer').length")
    page.evaluate("sendEvent({type:'reconnected'})")
    wait_until(page, "n=>reads.filter(id=>id==='reviewer').length>n", before)
    print('PASS slow member settings and reconnect refresh after missed settings events',flush=True)


def verify_composer(page, skin):
    mobile = skin != 'desktop'
    enter(page, skin, FIXTURE)
    if mobile:
        page.evaluate("""KhAndroid.openSettings=id=>{window.nativeSettingsTarget=id};
            KhAndroid.openMemberSettings=(id,mode)=>{window.nativeSettingsTarget=[id,mode]}""")
    page.locator('.wb-rail [data-action=select-group][data-id=journal]').first.click()
    bar = page.locator('.wb-group-model')
    field = page.locator('#wb-composer-input')
    expect(bar).to_have_count(0)
    if mobile:
        picker = page.locator('[data-pop=targets]')
        picker.click()
        pick = page.locator('.m-target-pop [data-action=toggle-target]')
    else:
        pick = page.locator('.wb-mention-bar [data-action=toggle-target]')
    pick.locator('xpath=self::*[@data-target="editor"]').click()
    expect(bar).to_contain_text('First')
    expect(bar).to_contain_text('低')
    pick.locator('xpath=self::*[@data-target="reviewer"]').click()
    expect(bar).to_have_count(0)
    if mobile:
        expect(picker).to_contain_text('2 位')
    pick.locator('xpath=self::*[@data-target="editor"]').click()
    if mobile:
        page.evaluate('mobileBack()')
    expect(bar).to_have_attribute('data-thread-id', 'reviewer')
    expect(bar).to_contain_text('Opus 5.5' if mobile else 'claude-opus-5-5')
    expect(bar).to_contain_text('中')
    field.fill('这条草稿属于审核人')
    bar.click()
    if mobile:
        assert page.evaluate('nativeSettingsTarget') == ['reviewer', 'background']
        expect(field).to_have_value('这条草稿属于审核人')
        page.evaluate('holdEditorRead=true')
        split_view(page, skin)
        expect(bar).to_have_attribute('data-thread-id','editor')
        picker.click()
        page.locator('.m-target-pop [data-action=member-page][data-id=neon]').click()
        expect(bar).to_have_attribute('data-thread-id', 'neon')
        expect(bar).to_have_text('Gemini 4 Neon· 高')
        wait_until(page, '()=>pollReady()')
        page.evaluate("sendEvent({type:'thread.settings',threadId:'editor',payload:{}})")
        wait_until(page,'()=>!!releaseEditorRead')
        page.evaluate('releaseEditorRead()')
        expect(bar).to_have_text('Gemini 4 Neon· 高')
        bar.click()
        assert page.evaluate('nativeSettingsTarget') == 'neon'
    else:
        expect(page.locator('#wb-form-member-settings')).to_be_visible()
        expect(field).to_have_value('这条草稿属于审核人')
    print('PASS',skin,'model and effort follow single recipient; multi-recipient routing preserved',flush=True)


if __name__=='__main__':
    with sync_playwright() as p:
        browser=p.chromium.launch(channel='msedge',args=['--disable-gpu'])
        for skin in ('minimal','codex','wechat','desktop'):
            mobile=skin!='desktop'
            page=browser.new_page(viewport={'width':360 if mobile else 1200,'height':800},is_mobile=mobile,has_touch=mobile)
            verify(page,skin)
            page.close()
            page=browser.new_page(viewport={'width':360 if mobile else 1200,'height':800},is_mobile=mobile,has_touch=mobile)
            verify_composer(page,skin)
            page.close()
        page=browser.new_page(viewport={'width':360,'height':800},is_mobile=True,has_touch=True)
        verify_delayed_read(page)
        page.close()
        browser.close()
