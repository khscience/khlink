"""Current and historical workbench checklists across a thread, merged group and member columns."""
import sys

from playwright.sync_api import expect, sync_playwright

from workbench_latest_anchor import enter, split_view, wait_until


CHECKLISTS = """
threads.push({id:'printer',title:'周刊打样',backend:'antigravity',status:'idle'});
members.push({threadId:'printer',role:'打样',backend:'antigravity'});
items.printer=[];
append('printer','userMessage','打样不需要清单。');
const currentTask={editor:null,reviewer:null,printer:null};
function setTask(id,key,steps) {
  const index=items[id].findIndex(v=>v.id===key);
  const order=index>=0 ? items[id][index].order : ++serial;
  const task={id:key,order,createdAt:order,text:'',
    type:id==='editor'?'plan':'claudeTaskList',
    taskList:{steps:steps.map(([content,status])=>({content,status}))}};
  if (index>=0) items[id][index]=task; else items[id].push(task);
  currentTask[id]=task;
}
function beginWithoutTask(id,text) {
  currentTask[id]=null;
  append(id,'userMessage',text);
}
setTask('editor','historical',[['昨日已经校稿','completed']]);
append('editor','agentMessage','昨日校稿完毕。');
beginWithoutTask('editor','请给新版图文定稿。');
setTask('editor','same-item-id',[['新版校对','completed'],['生成样张','in_progress']]);
append('editor','agentMessage','这是新版校样。');
setTask('reviewer','same-item-id',[['独立检查配图','completed'],['备用封面','skipped']]);
append('reviewer','agentMessage','配图已确认。');
window.updateEditor=()=>{
  setTask('editor','same-item-id',[['新版校对','completed'],['生成样张','completed'],['送印','in_progress']]);
  sendEvent({type:'items.updated',threadId:'editor',payload:{updatedAt:Date.now()}});
};
window.clearEditor=()=>{
  beginWithoutTask('editor','下一轮不需要清单。');
  sendEvent({type:'items.updated',threadId:'editor',payload:{updatedAt:Date.now()}});
};
const baseRequest=window.testRequest;
window.testRequest=async(method,path,body)=>{
  if(path.includes('/items?')){
    const id=path.split('/')[3];
    const value=await baseRequest(method,path,body);
    return {...value,taskList:structuredClone(currentTask[id])};
  }
  if(path.includes('/timeline?')){
    const entries=members.flatMap(m=>items[m.threadId].map(v=>{
      const entry={...m,id:m.threadId+':'+v.id,at:v.createdAt,order:v.order,text:v.text};
      if(v.type==='plan'||v.type==='claudeTaskList') return {...entry,kind:'taskList',item:v};
      return {...entry,kind:v.type==='userMessage'?'user':'agent'};
    })).sort((a,b)=>a.at-b.at);
    return structuredClone({group,entries,limitPerMember:40,members:members.map(m=>({
      ...m,status:threads.find(t=>t.id===m.threadId).status,taskList:currentTask[m.threadId]
    }))});
  }
  return baseRequest(method,path,body);
};
"""


def scroll_to_history(scroll):
    return scroll.evaluate("""async e=>{
      e.scrollTop=35;
      await new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done)));
      return e.scrollTop;
    }""")


def check_dock_position(dock, scroll, composer):
    assert dock.evaluate("e=>!e.closest('#wb-stream,.wb-split-col-stream')")
    footer = dock.bounding_box()
    reading = scroll.bounding_box()
    field = composer.bounding_box()
    assert footer and reading and field
    assert reading['y'] < footer['y'] and footer['y'] + footer['height'] <= field['y'] + 2, (reading, footer, field)


def exercise(page, skin):
    mobile = skin != 'desktop'
    enter(page, skin, CHECKLISTS)
    rail = page.locator('.wb-rail')
    composer = page.locator('#wb-composer-input')
    current = '.wb-task-dock details[data-task-thread=editor]'
    old = '#wb-stream details[data-task-thread=editor]'
    dock = page.locator(current)
    stream = page.locator('#wb-stream')
    rail.locator('[data-action=select-thread][data-id=editor]').first.click()
    expect(dock.locator('summary')).to_contain_text('1/2')
    if mobile:
        # The phone keeps a running list folded until it is tapped.
        expect(dock).not_to_have_attribute('open', '')
        dock.locator('summary').click()
    expect(dock.locator('.m-task-steps')).to_be_visible()
    historical = page.locator(old)
    expect(historical).to_have_count(1)
    expect(historical.locator('li')).to_contain_text('昨日已经校稿')
    expect(historical).not_to_have_attribute('open', '')
    assert historical.evaluate("""e=>{
       const texts=[...e.parentElement.children];
       const previous=texts.findIndex(node=>node.textContent.includes('昨日校稿完毕。'));
       const next=texts.findIndex(node=>node.textContent.includes('请给新版图文定稿。'));
       return previous>=0&&texts.indexOf(e)>previous&&next>texts.indexOf(e);
    }"""), 'The historical checklist belongs after the last reply and before the next user message.'
    check_dock_position(dock, stream, composer)
    before = scroll_to_history(stream)
    assert before > 0
    check_dock_position(dock, stream, composer)
    if mobile:
        page.evaluate('mobileBack()')
    rail.locator('[data-action=select-group][data-id=journal]').first.click()
    expect(dock.locator('summary')).to_contain_text('1/2')
    reviewer = page.locator('.wb-task-dock details[data-task-thread=reviewer]')
    expect(reviewer.locator('summary')).to_contain_text('全部完成')
    expect(reviewer).not_to_have_attribute('open', '')
    expect(page.locator('.wb-task-dock details')).to_have_count(2)
    expect(page.locator(old)).to_have_count(1)
    check_dock_position(dock, stream, composer)
    split_view(page, skin)
    cols = page.locator('.wb-split-col')
    editor_col = cols.filter(has=page.locator('[data-reader=editor]'))
    reviewer_col = cols.filter(has=page.locator('[data-reader=reviewer]'))
    editor_scroll = editor_col.locator('.wb-split-col-stream')
    expect(editor_col.locator(current)).to_have_count(1)
    expect(editor_col.locator('[data-task-thread=reviewer]')).to_have_count(0)
    expect(reviewer_col.locator('[data-task-thread=editor]')).to_have_count(0)
    split_composer = composer if mobile else editor_col.locator('.wb-pane-input')
    check_dock_position(editor_col.locator(current), editor_scroll, split_composer)
    before = scroll_to_history(editor_scroll)
    if mobile:
        page.evaluate("KhMobileWorkbench.goToMember('reviewer')")
    expect(reviewer.locator('summary')).to_be_visible()
    reviewer.locator('summary').click()
    expect(reviewer.locator('li').first).to_have_text('独立检查配图')
    if mobile:
        page.evaluate("KhMobileWorkbench.goToMember('printer')")
        expect(cols.filter(has=page.locator('[data-reader=printer]')).locator('details[data-task-thread]')).to_have_count(0)
        page.evaluate("KhMobileWorkbench.goToMember('editor')")
    expect(dock.locator('summary')).to_contain_text('1/2')
    dock.locator('summary').click()
    expect(dock).not_to_have_attribute('open', '')
    wait_until(page, '()=>pollReady()')
    page.evaluate('updateEditor()')
    expect(dock.locator('summary')).to_contain_text('2/3', timeout=15_000)
    expect(dock).not_to_have_attribute('open', '')
    after = editor_scroll.evaluate('e=>e.scrollTop')
    assert abs(after-before) < 3, (skin, 'refresh moved the history reader', before, after)
    wait_until(page, '()=>pollReady()')
    page.evaluate('clearEditor()')
    expect(dock).to_have_count(0, timeout=15_000)
    expect(editor_col.locator('.wb-split-col-stream [data-task-thread=editor]')).to_have_count(2)
    if not mobile:
        expect(reviewer.locator('.m-task-steps')).to_be_visible()
    print('PASS',skin,'current and historical checklists, grouped/independent members, live updates, scroll and clearing',flush=True)


if __name__ == '__main__':
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch(channel='msedge', args=['--disable-gpu'])
        for skin in sys.argv[1:] or ('minimal','codex','wechat','desktop'):
            mobile = skin != 'desktop'
            page = browser.new_page(viewport={'width':370 if mobile else 1280,'height':800},
                                    is_mobile=mobile, has_touch=mobile, reduced_motion='reduce')
            exercise(page, skin)
            page.close()
        browser.close()
