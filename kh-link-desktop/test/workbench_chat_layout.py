"""Check desktop reading layout, folded steps, selection and composing. Optional screenshot directory."""
import sys
from pathlib import Path
from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[2]
FIXTURE = """
const now=Date.now(), threads=[{id:'launch',title:'发布前检查',cwd:'C:/Projects/协作工作台',backend:'codex',status:'idle',updatedAt:now}];
const members=[{threadId:'launch',backend:'codex',title:'发布前检查',role:'实现',status:'idle'},{threadId:'review',backend:'claude',title:'验收',role:'验收',status:'idle'}];
const group={id:'release',name:'桌面发布验收',mode:'teamwork',members};
const item=(id,type,text)=>({id,type,text,createdAt:now-600000});
const items=[
  item('1','userMessage','请检查桌面端的版本，并整理这次发布需要验证的内容。'),
  item('2','agentMessage','我先核对安装包的版本，再验证连接器是否正常启动。'),
  {...item('3','commandExecution',''),command:'检查版本',output:'版本检查通过'},
  item('4','hidden',''),
  item('5','agentMessage',' \\n '),
  {...item('6','commandExecution',''),command:'检查连接器',output:'连接正常'},
  item('7','agentMessage','桌面端已启动，连接器也已经连上。\\n\\n**这次验收覆盖三项操作**\\n\\n1. 从列表打开原来的对话。\\n2. 用键盘在输入框里补充要求。\\n3. 展开执行记录，核对命令的输出。'),
  item('8','agentMessage','检查结果已保存。可以继续在这个对话里补充验收项目。')
];
const entries=[{threadId:'launch',role:'实现',backend:'codex',kind:'agent',text:'安装包已经准备好。'},
 {threadId:'launch',role:'实现',backend:'codex',kind:'agent',text:'连接器启动正常，可以开始检查。'},
 {threadId:'review',role:'验收',backend:'claude',kind:'agent',text:'我会按约定完成验收，并汇总结果。'}].map((e,i)=>({...e,id:'g'+i,at:now+i}));
window.tickets=[];
window.__TAURI__={app:{getVersion:async()=>'0.3.11'},event:{listen:async()=>()=>{}},core:{invoke:async(cmd,args={})=>{
 if(cmd==='workbench_request'){
  const r=args.route;
  if(r==='/workbench/bootstrap')return {threads,groups:[group],storageScope:'chat-qa',workspace:'C:/Projects/协作工作台',backends:[]};
  if(r==='/workbench/groups')return {groups:[group],storageScope:'chat-qa'};
  if(r.includes('/timeline?'))return {group,members,entries};
  if(r.includes('/items?'))return {items,followups:window.queueRows||[]};
  if(r==='/workbench/command'){
    tickets.push(args.body);
    const action=args.body.action;
    if(action==='followup.cancel'||action==='followup.steer'){
      if(action==='followup.steer')await new Promise(resolve=>window.finishSteer=resolve);
      window.queueRows=queueRows.filter(it=>it.id!==args.body.args.id);
      return {ok:true,result:{cancelled:action==='followup.cancel',accepted:action==='followup.steer'}};
    }
    return {ok:true,result:{accepted:true,threadId:'launch'}};
  }
  return {};
 }
 return {};
}}};
"""


def verify(page, image_dir, width):
    page.add_init_script(FIXTURE)
    page.goto((ROOT/'kh-link-desktop/src/index.html').as_uri())
    page.evaluate("KhProfiles.navigate('workbench')")
    page.locator('.wb-rail [data-action=select-thread][data-id=launch]').click()
    stream=page.locator('#wb-stream')
    expect(stream.locator('article.is-agent')).to_have_count(3)
    expect(stream.locator('.wb-msg-head:visible, .wb-msg-foot:visible, .wb-msg-action:visible')).to_have_count(0)
    steps=stream.locator('details.wb-steps')
    expect(steps).to_have_count(1)
    expect(steps.locator('>summary')).to_contain_text('2 条命令')
    steps.locator('>summary').press('Enter')
    expect(steps).to_have_attribute('open','')
    expect(steps.get_by_text('检查版本',exact=False)).to_contain_text('版本检查通过')
    expect(steps.get_by_text('检查连接器',exact=False)).to_contain_text('连接正常')
    steps.locator('>summary').press('Enter')
    expect(steps).not_to_have_attribute('open','')
    reply=stream.locator('article.is-agent').first
    assert reply.locator('p').evaluate("e=>getComputedStyle(e).userSelect")=='text'
    reply.locator('p').click(button='right')
    dialog=page.get_by_role('dialog',name='回复操作')
    expect(dialog).to_be_visible()
    dialog.get_by_role('button',name='取消').click()
    gap=stream.locator('article.is-agent').last.evaluate("(e)=>e.getBoundingClientRect().top-e.previousElementSibling.getBoundingClientRect().bottom")
    assert 5<=gap<=20,gap
    composer=page.locator('#wb-composer-input')
    composer.fill('请补充一次断线重连的测试。')
    assert composer.evaluate("e=>[getComputedStyle(e).outlineStyle,getComputedStyle(e).boxShadow]")==['none','none']
    assert not page.evaluate("document.documentElement.scrollWidth>innerWidth")
    if image_dir: page.screenshot(timeout=30000,path=image_dir/f'desktop-conversation-{width}.png')
    composer.press('Enter')
    page.wait_for_function("tickets.some(t=>t.action==='turn.start')")
    page.evaluate("""async()=>{window.queueRows=[
      {id:'next',state:'desktop_queued',text:'请补充这次发布需要核对的事项。'.repeat(15)},
      {id:'pending',state:'pending',text:'等检查完成再更新记录。'},
      {id:'failed',state:'failed',text:'上一条补充说明',reason:'目标会话尚未就绪'}
    ];await KhWorkbench.refreshCurrent()}""")
    queue=page.locator('.wb-queue-panel')
    expect(queue.locator(':scope > summary')).to_contain_text('3 条')
    expect(queue.locator(':scope > summary')).to_contain_text('1 条需处理')
    expect(queue.locator('button:visible')).to_have_count(0)
    qb=queue.bounding_box()
    ib=page.locator('.wb-composer-box').bounding_box()
    assert abs(qb['x']-ib['x'])<=2 and abs(qb['width']-ib['width'])<=2,(qb,ib)
    if image_dir: page.screenshot(timeout=30000,path=image_dir/f'desktop-queue-{width}.png')
    queue.locator(':scope > summary').click()
    first=queue.locator('.wb-queue-row').filter(has_text='请补充这次')
    pending=queue.locator('.wb-queue-row').filter(has_text='等检查')
    failed=queue.locator('.wb-queue-row').filter(has_text='上一条补充说明')
    expect(first.locator('.wb-queue-text')).to_be_visible()
    expect(first.locator('.wb-queue-text')).to_have_text('请补充这次发布需要核对的事项。'*15)
    expect(failed).to_contain_text('目标会话尚未就绪')
    pending.get_by_role('button',name='取消',exact=True).click()
    dialog=page.get_by_role('dialog')
    dialog.get_by_role('button',name='取消',exact=True).click()
    expect(pending).to_be_visible()
    assert not page.evaluate("tickets.some(x=>x.args?.id==='pending')")
    pending.get_by_role('button',name='取消',exact=True).click()
    dialog.get_by_role('button',name='取消这条消息',exact=True).click()
    expect(pending).to_have_count(0)
    if image_dir: page.screenshot(timeout=30000,path=image_dir/f'desktop-queue-open-{width}.png')
    first.get_by_role('button',name='立即引导').click()
    expect(first.get_by_role('button',name='取消')).to_be_disabled()
    page.evaluate('finishSteer()')
    expect(first).to_have_count(0)
    failed.get_by_role('button',name='关闭提示').click()
    expect(queue).to_have_count(0)
    page.locator('.wb-rail [data-action=select-group][data-id=release]').click()
    expect(stream.locator('.wb-author')).to_have_count(2)
    expect(stream.locator('article.is-agent')).to_have_count(3)
    expect(stream.locator('.wb-msg-action:visible')).to_have_count(0)
    if image_dir: page.screenshot(timeout=30000,path=image_dir/f'desktop-group-{width}.png')
    print(width,'single, group, user bubble, folded commands, contextual actions, selection and send PASS',flush=True)


if __name__=='__main__':
    dest=Path(sys.argv[1]) if len(sys.argv)>1 else None
    if dest: dest.mkdir(parents=True,exist_ok=True)
    with sync_playwright() as playwright:
        browser=playwright.chromium.launch(channel='msedge')
        for width,height in [(1360,850),(880,690)]:
            page=browser.new_page(viewport={'width':width,'height':height},reduced_motion='reduce')
            page.set_default_timeout(12000)
            verify(page,dest,width)
            page.close()
        browser.close()
