"""Exercise pending messages through the workbench entry points in all four layouts."""
from playwright.sync_api import expect, sync_playwright

from workbench_latest_anchor import enter, split_view, wait_until


MEDIA = """
const image='data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAgMBAeMWyokAAAAASUVORK5CYII=';
window.queuePicture=image;
const ref='wb-upload:2026-12-01/11111111-page.png';
const queueByThread={editor:[],reviewer:[]};
const ordinary=testRequest;
window.testRequest=async(method,path,body)=>{
  if(path==='/workbench/attachments') return {kind:'image',name:'封面.png',mimeType:'image/png',path:'C:/attachments/page.png'};
  if(path.startsWith('/workbench/image?')) return {dataUrl:image,mimeType:'image/png'};
  if(path==='/workbench/groups/journal/send') {
    const item={id:'from-group',text:body.text,state:'desktop_queued'};
    queueByThread.reviewer=[item];
    return {results:[{threadId:'reviewer',role:'配图',ok:true,requestId:item.id,result:{queued:true,item}}]};
  }
  if(path==='/workbench/command'){
    const {action,args}=body;
    if(action==='followup.enqueue'){
      if(window.failNextQueue){window.failNextQueue=false; throw Error('连接中断');}
      window.queuedPacket=args;
      return new Promise(resolve=>{window.ack=()=>resolve({result:{queued:true,item:queueByThread.editor[0]}})});
    }
    if(action==='followup.cancel') {
      queueByThread[args.threadId]=queueByThread[args.threadId].filter(f=>f.id!==args.id);
      window.cancelled=args;
      return {result:{cancelled:true}};
    }
  }
  const response=await ordinary(method,path,body);
  if(path.includes('/items?'))response.followups=structuredClone(queueByThread[path.split('/')[3]]);
  if(path.includes('/timeline?'))for (const m of response.members)m.followups=structuredClone(queueByThread[m.threadId]);
  return response;
};
window.ackQueue=()=>{
  const {requestId,text}=queuedPacket;
  queueByThread.editor=[{id:requestId,state:'desktop_queued',text,attachments:[{name:'封面.png',mimeType:'image/png'},{name:'说明.md'},{name:'封底.png',mimeType:'image/png'}], imageRefs:[{ref,index:0},{ref:ref+'2',index:2}]}];
  ack();
};
window.deliver=()=>{
  const packet=queuedPacket;
  queueByThread.editor=[];
  items.editor.push({id:'delivered',type:'userMessage',text:packet.text,images:[image],requestId:packet.requestId});
  return KhWorkbench.refreshCurrent();
};
window.memberQueues=()=>{
  queueByThread.editor=[{id:'front',text:'编辑成员的封面',state:'desktop_queued',imageRefs:[{ref}]}];
  queueByThread.reviewer=[{id:'back',text:'排版成员的补充',state:'pending'}];
};
"""


def verify(page, skin):
    enter(page, skin, MEDIA)
    page.locator('.wb-rail [data-action=select-thread][data-id=editor]').first.click()
    text = '请保留原图并核对说明。' * 11 + '\n再补上日期。'
    image_bytes = bytes(page.evaluate("()=>Array.from(atob(queuePicture.split(',')[1]),ch=>ch.charCodeAt(0))"))
    page.locator('#wb-attach-input').set_input_files({'name':'封面.png','mimeType':'image/png','buffer':image_bytes})
    expect(page.locator('#wb-attach-chips img')).to_have_count(1)
    page.locator('#wb-composer-input').fill(text)
    page.locator('[data-action=send-queue]').click()
    panel = page.locator('.wb-queue-panel')
    stream = page.locator('#wb-stream')
    expect(panel).to_be_visible()
    expect(panel.locator('summary')).to_contain_text('请保留原图')
    expect(panel.locator('summary img')).to_have_count(1)
    expect(stream).not_to_contain_text('请保留原图')
    panel.locator('summary').click()
    expect(panel).to_have_attribute('open','')
    row = panel.locator('.wb-queue-row')
    expect(row.locator('.wb-queue-text')).to_have_text(text)
    expect(row.locator('[role=status]')).to_have_text('正在排队')
    wait_until(page, '()=>Boolean(window.ack)')
    page.evaluate('ackQueue()')
    expect(row.locator('[role=status]')).to_have_text('已排队')
    expect(panel).to_have_attribute('open','')
    expect(stream).not_to_contain_text('请保留原图')
    assert row.locator('.wb-queue-text').bounding_box()['width'] >= row.bounding_box()['width'] * .92
    expect(row.locator('.wb-queue-images img')).to_have_count(2)
    expect(row.locator('.wb-queue-files')).to_have_text('说明.md')
    row.locator('[data-action=open-lightbox]').first.click()
    if skin == 'desktop':
        drawer_img = page.locator('#chrome-side-drawer img').first
        expect(drawer_img).to_be_visible()
        wait_until(page, "()=>document.querySelector('#chrome-side-drawer img')?.naturalWidth===1")
        page.locator('#chrome-side-drawer [data-cd=close-side]').click()
    else:
        expect(page.locator('.wb-lb-img')).to_be_visible()
        wait_until(page,"()=>document.querySelector('.wb-lb-img')?.naturalWidth===1")
        page.get_by_role('dialog',name='图片放大预览').get_by_role('button',name='关闭',exact=True).click()
    page.evaluate('deliver()')
    expect(panel).to_have_count(0)
    expect(stream.locator('.is-user').filter(has_text='请保留原图')).to_have_count(1)
    expect(stream.locator('.wb-outgoing')).to_have_count(0)
    page.evaluate("window.failNextQueue=true")
    page.locator('#wb-attach-input').set_input_files({'name':'封面.png','mimeType':'image/png','buffer':image_bytes})
    page.locator('#wb-composer-input').fill('稍后附图')
    page.locator('[data-action=send-queue]').click()
    panel.locator('summary').wait_for()
    if not panel.evaluate('el=>el.open'):
        panel.locator('summary').click()
    expect(panel.locator('.wb-queue-reason')).to_contain_text('连接中断')
    expect(stream).not_to_contain_text('稍后附图')
    page.locator('#wb-composer-input').fill('另一段草稿')
    panel.get_by_role('button',name='放回输入框').click()
    expect(page.locator('#wb-composer-input')).to_have_value('另一段草稿\n稍后附图')
    expect(page.locator('#wb-attach-chips img')).to_have_count(1)
    expect(panel).to_have_count(0)
    if skin != 'desktop':
        page.evaluate('mobileBack()')
    page.evaluate('memberQueues()')
    page.locator('.wb-rail [data-action=select-group][data-id=journal]').first.click()
    group_panel=page.locator('#wb-g-queue .wb-queue-panel')
    expect(group_panel.locator('summary')).to_contain_text('2 条')
    expect(group_panel.locator('summary img')).to_be_visible()
    group_panel.locator('summary').click()
    expect(group_panel.locator('.wb-queue-row')).to_have_count(2)
    expect(group_panel.locator('.wb-queue-images img')).to_be_visible()
    if skin != 'desktop':
        split_view(page,skin)
        page.evaluate("KhMobileWorkbench.goToMember('reviewer')")
        expect(group_panel.locator('summary')).to_contain_text('待发送')
        expect(group_panel.locator('summary')).to_contain_text('排版成员')
        if not group_panel.evaluate('el=>el.open'):
            group_panel.locator('summary').click()
    group_panel.locator('.wb-queue-row').filter(has_text='排版成员').get_by_role('button',name='取消',exact=True).click()
    if skin == 'desktop':
        page.get_by_role('button',name='取消这条消息',exact=True).click()
    wait_until(page,"()=>window.cancelled?.threadId==='reviewer' && cancelled.id==='back'")
    expect(group_panel.locator('.wb-queue-row').filter(has_text='排版成员')).to_have_count(0)
    page.locator('#wb-composer-input').fill('把补充的那张图也收进来')
    page.locator('[data-action=send-group]').click()
    expect(group_panel.locator('.wb-queue-row').filter(has_text='把补充的那张图')).to_have_count(1)
    expect(page.locator('#wb-body-slot')).not_to_contain_text('把补充的那张图')
    expect(page.locator('[data-action=send-group]')).to_be_enabled()
    print('PASS', skin, 'queue-only pending, full text, inline thumbnail, gallery, delivery and group member routing', flush=True)


if __name__ == '__main__':
    with sync_playwright() as manager:
        browser=manager.chromium.launch(channel='msedge',args=['--disable-gpu'])
        for skin in ('codex','minimal','wechat','desktop'):
            page=browser.new_page(viewport={'width':1080 if skin=='desktop' else 360,'height':780},reduced_motion='reduce')
            page.set_default_timeout(12000)
            verify(page,skin)
            page.close()
        browser.close()
