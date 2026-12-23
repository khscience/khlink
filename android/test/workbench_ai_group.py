"""Run the AI group wizard from the desktop rail and the native Android action bridge."""
from playwright.sync_api import expect, sync_playwright
from workbench_list_search import ORIGIN, ROOT, serve

FIXTURE = """
const workspace = 'C:/qa';
const group = {id:'group-reviewed',name:'待办验收组',mode:'parallel',members:[{role:'实现',threadId:'task',backend:'codex'}]};
const preview={spec:{name:group.name,mode:group.mode,goal:'完成待办工具'},plan:[{agent:'codex',role:'实现',task:'完成核心逻辑'}],
  warnings:[],files:['group.json','members/01.md']};
window.testRequest=async(method,path,body)=>{
  const job=JSON.parse(sessionStorage.testPlan||'null');
  const groupList=job?.status==='created'?[group]:[];
  if(path==='/workbench/bootstrap') {window.didBootstrap=true;return {storageScope:'test-pc',workspace,threads:[],groups:groupList,recentWorkdirs:['C:/recent'],seq:1};}
  if(path==='/workbench/groups') return {storageScope:'test-pc',groups:groupList};
  if(path.includes('/timeline?')) return {group,members:group.members,entries:[]};
  if(path.endsWith('/events') || path.includes('/events?')) return new Promise(()=>{});
  if(path==='/workbench/group-plans'){
    if(sessionStorage.testKey && sessionStorage.testKey!==body.requestId) throw Error('重复生成');
    if(body.cwd!=='C:/recent') throw Error('错误的目录');
    if(body.requirement!=='让一个团队完成待办工具') throw Error('需求丢失');
    sessionStorage.testKey=body.requestId;
    const first=!job, response=job||{id:'job-1',status:'planning'};
    sessionStorage.testPlan=JSON.stringify(response);
    if(first) throw Error('电脑已收到，回执在路上丢失');
    return response;
  }
  if(path==='/workbench/group-plans/job-1/create'){
    const calls=Number(sessionStorage.createCalls||0)+1;
    sessionStorage.createCalls=calls;
    if(calls>1) throw Error('重复创建');
    sessionStorage.testPlan=JSON.stringify({id:'job-1',status:'creating'});
    throw Error('创建后连接中断');
  }
  if(path==='/workbench/group-plans/job-1'){
    if(job.status==='planning') return {id:'job-1',status:'ready',preview};
    if(job.status==='creating'){
      const result={id:'job-1',status:'created',result:{group,created:[{role:'实现'}],failed:[],
        files:{dir:'C:/recent/.khlink/groups/待办验收组',files:preview.files}}};
      if (sessionStorage.partial==='yes') { result.result.failed=[{role:'验收',error:'会话创建失败'}]; delete result.result.files; }
      sessionStorage.testPlan=JSON.stringify(result);
      return result;
    }
    return job;
  }
  return {items:[]};
};
"""

MOBILE = """
window.KhAndroid={send(id,method,path,raw){
  testRequest(method,path,JSON.parse(raw||'{}')).then(value=>acceptWorkbench(id,true,JSON.stringify({value})),
    err=>acceptWorkbench(id,false,err.message));
}};
"""
DESKTOP = """
window.__TAURI__={app:{getVersion:async()=>'0.3.0'},event:{listen:async()=>()=>{}},
  core:{invoke:async(command,args={})=>command==='workbench_request'?testRequest(args.method,args.route,args.body):
    command==='workbench_is_available'?true:{}}};
"""


def open_wizard(page, skin):
    if skin == 'desktop':
        page.locator('.wb-rail [data-action=open-group-plan]').click()
    else:
        assert page.evaluate("KhMobileWorkbench.openListAction('open-group-plan')")
    return page.locator('#wb-form-group-plan')


def verify(page, skin):
    if skin == 'desktop':
        location = (ROOT/'kh-link-desktop/src/index.html').as_uri()
    else:
        location = ORIGIN+'mobile.html'
        page.route(ORIGIN+'**',serve)
    page.add_init_script(FIXTURE + (DESKTOP if skin == 'desktop' else MOBILE))
    def enter():
        page.goto(location)
        if skin == 'desktop':
            page.evaluate("KhProfiles.navigate('workbench')")
        else:
            page.evaluate("id=>applyWorkbenchTheme({id,tokens:{}})",skin)
        page.wait_for_function("window.didBootstrap")
        page.evaluate("KhWorkbench.reloadIndex()")
    enter()
    form = open_wizard(page,skin)
    expect(form).to_have_attribute('data-status','edit')
    form.get_by_label('你想让这个团队完成什么？').fill('让一个团队完成待办工具')
    form.get_by_label('电脑上的项目目录').select_option('C:/recent')
    page.evaluate('KhWorkbench.reloadIndex()')
    expect(form.get_by_label('你想让这个团队完成什么？')).to_have_value('让一个团队完成待办工具')
    form.get_by_role('button',name='生成方案').click()
    expect(form.get_by_role('alert')).to_contain_text('回执')
    first = page.evaluate('sessionStorage.testKey')
    form.get_by_role('button',name='重试').click()
    expect(form).to_have_attribute('data-status','ready')
    expect(form).to_contain_text('完成核心逻辑')
    expect(form).to_contain_text('members/01.md')
    assert page.evaluate('sessionStorage.testKey') == first
    assert not page.evaluate('sessionStorage.createCalls')
    if skin == 'minimal':
        page.evaluate("sessionStorage.partial='yes'")
    form.get_by_role('button',name='确认创建').click()
    expect(form.get_by_role('alert')).to_contain_text('中断')
    form.get_by_role('button',name='收起').click()
    # Simulate closing the WebView while the connector creates the sessions and files.
    enter()
    form = open_wizard(page,skin)
    expect(form).to_have_attribute('data-status','created')
    if skin == 'minimal':
        expect(form).to_contain_text('群已建立，部分初始化未完成')
        expect(form).to_contain_text('会话创建失败')
        expect(form).not_to_contain_text('members/01.md')
        expect(form).to_contain_text('尚未收到文件写入记录')
    else:
        expect(form).to_contain_text('C:/recent/.khlink/groups/待办验收组')
    assert page.evaluate('sessionStorage.createCalls') == '1'
    form.get_by_role('button',name='进入协作群').click()
    expect(form).to_have_count(0)
    expect(page.locator('#wb-stage')).to_have_attribute('data-group-id','group-reviewed')
    print(skin, 'requirement, recent directory, lost acknowledgments, preview, recovery and group creation PASS',flush=True)



def verify_cold(browser):
    page=browser.new_page(viewport={'width':340,'height':650},is_mobile=True,has_touch=True)
    page.route(ORIGIN+'**',serve)
    page.add_init_script(FIXTURE + """
const original = testRequest;
const gate = new Promise(done => window.releaseBootstrap = done);
window.testRequest = async (method,path,body) => {
  if(path==='/workbench/bootstrap') await gate;
  return original(method,path,body);
};
""" + MOBILE)
    page.goto(ORIGIN+'mobile.html')
    form=open_wizard(page,'codex')
    expect(form).to_have_attribute('data-status','connecting')
    page.evaluate('releaseBootstrap()')
    expect(form).to_have_attribute('data-status','edit')
    expect(form.get_by_label('电脑上的项目目录')).to_have_value('C:/qa')
    page.close()
    print('cold mobile startup loads the correct computer workspace PASS',flush=True)


if __name__ == '__main__':
    with sync_playwright() as playwright:
        browser=playwright.chromium.launch(channel='msedge')
        for skin in ['desktop','codex','minimal','wechat']:
            page=browser.new_page(viewport={'width':1280,'height':800} if skin=='desktop' else {'width':340,'height':650},
                is_mobile=skin!='desktop',has_touch=skin!='desktop')
            page.set_default_timeout(20000)
            verify(page,skin)
            page.close()
        verify_cold(browser)
        browser.close()
