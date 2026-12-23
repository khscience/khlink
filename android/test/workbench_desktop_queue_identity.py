"""Claude desktop queue must replace only the matching optimistic message."""
from playwright.sync_api import expect, sync_playwright
from workbench_latest_anchor import enter, wait_until
from workbench_queue_tray import MEDIA

RACE = MEDIA + """
threads[0].backend='claude'; members[0].backend='claude';
const prevRequest=window.testRequest;
window.pendingSends=[];
window.testRequest=async(method,path,body)=>{
  if(path==='/workbench/command' && body.action==='turn.steer')
    return new Promise(resolve=>pendingSends.push({args:body.args,resolve}));
  if(path==='/workbench/groups/journal/send') {
    window.groupRequest='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    return {results:[{threadId:'editor',role:'编辑',ok:true,requestId:groupRequest,
      result:{accepted:true,deliveredTo:'desktop'}}]};
  }
  return prevRequest(method,path,body);
};
window.acceptSend=()=>pendingSends.at(-1).resolve({result:{accepted:true,deliveredTo:'desktop'}});
window.ownDesktopQueue=(index=0)=>{
  const msg=pendingSends[index].args;
  return {id:'desktop-'+index,requestId:msg.requestId,state:'desktop_queued',origin:'desktop',text:msg.text};
};
window.refreshQueue=async(rows)=>{queueByThread.editor=rows;await KhWorkbench.refreshCurrent()};
window.pushOwnQueue=index=>queueByThread.editor.push(ownDesktopQueue(index));
window.clearQueues=()=>{queueByThread.editor=[];queueByThread.reviewer=[]};
window.completeOwn=async(index,keepQueue=false)=>{
  const msg=pendingSends[index].args;
  if(!keepQueue) queueByThread.editor=queueByThread.editor.filter(row=>row.requestId!==msg.requestId);
  items.editor.push({id:'history-'+index,type:'userMessage',text:msg.text,requestId:msg.requestId,
    createdAt:Date.now(),images:index===0?[queuePicture]:[]});
  await KhWorkbench.refreshCurrent();
};
"""


def verify(page, skin):
    enter(page, skin, RACE)
    page.locator('.wb-rail [data-action=select-thread][data-id=editor]').first.click()
    page.evaluate("refreshQueue([{id:'unrelated',origin:'desktop',state:'desktop_queued',text:'进展怎么样了'}])")
    text='进展怎么样了'
    image=bytes(page.evaluate("()=>Array.from(atob(queuePicture.split(',')[1]),ch=>ch.charCodeAt(0))"))
    page.locator('#wb-attach-input').set_input_files({'name':'封面.png','mimeType':'image/png','buffer':image})
    page.locator('#wb-composer-input').fill(text)
    if skin != 'desktop':
        page.locator('[data-action=set-send-mode][data-steer="1"]').click()
    page.locator('[data-action=send-steer]').click()
    wait_until(page, '()=>pendingSends.length===1')
    page.evaluate('acceptSend()')
    expect(page.locator('#wb-stream .wb-outgoing')).to_contain_text('已提交')
    expect(page.locator('.wb-queue-panel summary')).to_contain_text(text)
    # The older desktop message is genuinely separate, despite identical text.
    assert page.locator('#wb-stream .wb-outgoing').count()==1
    page.evaluate("refreshQueue([{id:'unrelated',origin:'desktop',state:'desktop_queued',text:'进展怎么样了'},ownDesktopQueue()])")
    expect(page.locator('#wb-stream .wb-outgoing')).to_have_count(0)
    panel=page.locator('.wb-queue-panel')
    panel.locator('summary').click()
    expect(panel.locator('.wb-queue-row')).to_have_count(2)
    own=panel.locator('.wb-queue-row').nth(1)
    expect(own.locator('.wb-queue-images img')).to_have_count(1)
    # History may arrive just before a stale queue snapshot is retired.
    page.evaluate('completeOwn(0,true)')
    expect(page.locator('#wb-stream .is-user').filter(has_text=text)).to_have_count(1)
    expect(panel.locator('.wb-queue-row')).to_have_count(1)
    page.evaluate("refreshQueue([{id:'unrelated',origin:'desktop',state:'desktop_queued',text:'进展怎么样了'}])")

    page.locator('#wb-composer-input').fill('下一条')
    page.locator('[data-action=send-steer]').click()
    wait_until(page, '()=>pendingSends.length===2')
    page.evaluate('pushOwnQueue(1)')
    wait_until(page, '()=>pollReady()')
    page.evaluate("sendEvent({type:'followup.queued',threadId:'editor',payload:ownDesktopQueue(1)})")
    page.evaluate('acceptSend()')
    page.evaluate('KhWorkbench.refreshCurrent()')
    expect(page.locator('#wb-stream .wb-outgoing').filter(has_text='下一条')).to_have_count(0)
    expect(panel.locator('summary')).to_contain_text('2 条' if skin!='desktop' else '2 条')
    wait_until(page, '()=>pollReady()')
    page.evaluate("sendEvent({type:'followup.started',threadId:'editor',payload:{id:pendingSends[1].args.requestId}})")
    expect(page.locator('#wb-stream .wb-outgoing').filter(has_text='下一条')).to_have_count(0)
    page.evaluate('completeOwn(1)')

    if skin!='desktop': page.evaluate('mobileBack()')
    page.evaluate('clearQueues()')
    page.locator('.wb-rail [data-action=select-group][data-id=journal]').first.click()
    page.locator('#wb-composer-input').fill('群组中的指令')
    page.locator('[data-action=send-group]').click()
    expect(page.locator('#wb-stream .wb-outgoing')).to_contain_text('群组中的指令')
    page.evaluate("refreshQueue([{id:'group-desktop',requestId:groupRequest,origin:'desktop',state:'desktop_queued',text:'群组中的指令'}])")
    expect(page.locator('#wb-stream .wb-outgoing')).to_have_count(0)
    expect(page.locator('#wb-g-queue .wb-queue-panel summary')).to_contain_text('群组中的指令')
    print('PASS',skin,'desktop queue identity, duplicate text, image, delivery and group',flush=True)


if __name__=='__main__':
    with sync_playwright() as manager:
        browser=manager.chromium.launch(channel='msedge',args=['--disable-gpu'])
        for skin in ('minimal','codex','wechat','desktop'):
            page=browser.new_page(viewport={'width':1080 if skin=='desktop' else 360,'height':780},reduced_motion='reduce')
            page.set_default_timeout(12000)
            verify(page,skin)
            page.close()
        browser.close()
