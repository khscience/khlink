"""Queue controls match the native phone surface without resending uncertain deliveries."""
from playwright.sync_api import expect, sync_playwright

from workbench_latest_anchor import enter, wait_until
from workbench_queue_tray import MEDIA


PARITY = """
const previousQueueRequest = testRequest;
window.parityImageRef = ref;
window.queueActionsSeen=[];
window.queueImageLoads=[];
window.testRequest=async(method,path,body)=>{
  if (path.startsWith('/workbench/image?')) queueImageLoads.push(new URL(path,location.href).searchParams.get('ref'));
  if (path==='/workbench/native/retry-queue') {
    queueActionsSeen.push({action:'retry',...body});
    return new Promise(resolve => { window.finishQueueRetry=()=>{
      if (!window.keepOldFailure) queueByThread[body.threadId]=queueByThread[body.threadId].filter(row=>row.id!==body.id);
      resolve({accepted:true});
    }});
  }
  if (path==='/workbench/native/steer-all') {
    queueActionsSeen.push({action:'all',...body});
    const accepted=window.partialBatch ? body.ids.slice(0,1) : body.ids;
    queueByThread[body.threadId]=queueByThread[body.threadId].filter(row=>!accepted.includes(row.id));
    return {result:window.antigravityBatch ? {steered:true,count:accepted.length} : {accepted:true,acceptedCount:accepted.length}};
  }
  if (path==='/workbench/command' && body.action==='followup.steer') {
    queueActionsSeen.push({action:'one',...body.args});
    queueByThread[body.args.threadId]=queueByThread[body.args.threadId].filter(row=>row.id!==body.args.id);
    return {result:{accepted:true}};
  }
  return previousQueueRequest(method,path,body);
};
window.setParityQueue=(rows)=>{
  queueByThread.editor=rows;
  queueByThread.reviewer=[];
};
window.useAntigravity=()=>{ threads[0].backend='antigravity'; members[0].backend='antigravity'; };
"""


def verify(page, skin):
    enter(page, skin, MEDIA + PARITY)
    page.evaluate("KhAndroid.copyText = value => window.copiedQueue = value")
    page.evaluate("setParityQueue([{id:'uncertain',state:'uncertain',text:'交付状态需要确认',reason:'正在核对'},"
                  "{id:'second',state:'desktop_queued',text:'不要从第一行发送这条'}])")
    page.locator('.wb-rail [data-action=select-group][data-id=journal]').first.click()
    panel = page.locator('#wb-g-queue .wb-queue-panel')
    expect(panel.locator('summary')).to_contain_text('需确认')
    expect(panel.locator('summary [data-action=queue-steer]')).to_have_count(0)
    expect(panel.locator('summary')).to_contain_text('交付状态需要确认')
    expect(panel.locator('[data-action=queue-steer][data-qid=second]')).to_have_count(1)
    page.evaluate("""async()=>{setParityQueue([{id:'uncertain',state:'uncertain',text:'交付状态需要确认',reason:'正在核对'},
      {id:'second',state:'desktop_queued',text:'排队一'}, {id:'third',state:'desktop_queued',text:'排队二'}])
      await KhWorkbench.refreshCurrent()}""")
    expect(panel.locator('summary [data-action=queue-steer-all]')).to_have_count(0)
    expect(panel.locator('.wb-queue-row [data-action=queue-steer-all][data-qid=second]')).to_have_count(1)
    page.evaluate("""async()=>{setParityQueue([{id:'uncertain',state:'uncertain',text:'交付状态需要确认',reason:'正在核对'}])
      await KhWorkbench.refreshCurrent()}""")
    assert panel.locator('.wb-queue-arrow').evaluate("e=>new DOMMatrix(getComputedStyle(e).transform).b") > .9
    expect(panel.get_by_role('button', name='重新发送')).to_have_count(0)
    panel.locator('summary').click()
    wait_until(page, "()=>new DOMMatrix(getComputedStyle(document.querySelector('#wb-g-queue .wb-queue-arrow')).transform).b < -.9")
    row = panel.locator('.wb-queue-row')
    expect(row.locator('.wb-queue-reason')).to_have_text('正在核对')
    row.get_by_role('button', name='复制待发送').click()
    assert page.evaluate('window.copiedQueue') == '交付状态需要确认'
    expect(panel.get_by_role('button', name='重新发送')).to_have_count(0)

    page.evaluate("""async()=>{setParityQueue([{id:'desktop',state:'failed',origin:'desktop',text:'电脑端失败'}]);await KhWorkbench.refreshCurrent()}""")
    expect(panel.get_by_role('button', name='重新发送')).to_have_count(0)

    page.evaluate("""async()=>{setParityQueue([{id:'failed',state:'failed',text:'确定失败的消息',reason:'连接被拒绝'}]);await KhWorkbench.refreshCurrent()}""")
    if panel.evaluate('el=>el.open'):
        panel.locator('summary').click()
    retry = panel.locator('summary').get_by_role('button', name='重新发送')
    expect(retry).to_be_visible()
    retry.click()
    wait_until(page, "()=>queueActionsSeen.some(item=>item.action==='retry')")
    assert page.evaluate("queueActionsSeen.find(item=>item.action==='retry').threadId") == 'editor'
    expect(panel.locator('summary').get_by_role('button', name='重新发送')).to_be_disabled()
    assert not panel.evaluate('el=>el.open'), 'header action must not toggle the panel'
    page.evaluate('finishQueueRetry()')
    expect(panel).to_have_count(0)

    # A replacement gets a new ID. A slow cancel must not leave the previous
    # failure stuck in the tray or let it be retried again on the next poll.
    page.evaluate("""async()=>{window.keepOldFailure=true;
      setParityQueue([{id:'old',state:'failed',text:'原消息'}]);await KhWorkbench.refreshCurrent()}""")
    retry.click()
    wait_until(page, "()=>queueActionsSeen.some(item=>item.action==='retry' && item.id==='old')")
    page.evaluate('finishQueueRetry()')
    expect(panel).to_have_count(0)
    page.evaluate("""async()=>{setParityQueue([{id:'old',state:'failed',text:'原消息'},
      {id:'replacement',state:'failed',text:'原消息'}]);await KhWorkbench.refreshCurrent()}""")
    expect(retry).to_be_enabled()
    expect(panel.locator('summary')).not_to_contain_text('2 条')
    page.evaluate("""async()=>{setParityQueue([{id:'old',state:'uncertain',text:'需要重新核对'}]);
      await KhWorkbench.refreshCurrent()}""")
    expect(panel).to_contain_text('需要重新核对')
    expect(retry).to_have_count(0)

    page.evaluate("""async()=>{setParityQueue([{id:'one',state:'desktop_queued',text:'第一条'},
      {id:'two',state:'desktop_queued',text:'第二条'}]);await KhWorkbench.refreshCurrent()}""")
    all_button = panel.locator('summary').get_by_role('button', name='全部立即引导')
    expect(all_button).to_be_visible()
    all_button.click()
    wait_until(page, "()=>queueActionsSeen.some(item=>item.action==='all')")
    assert page.evaluate("queueActionsSeen.find(item=>item.action==='all').ids") == ['one', 'two']
    assert page.evaluate("queueActionsSeen.find(item=>item.action==='all').threadId") == 'editor'
    assert page.evaluate("queueActionsSeen.find(item=>item.action==='all').backend") == 'codex'
    expect(panel).to_have_count(0)

    page.evaluate("""async()=>{window.partialBatch=true;setParityQueue([{id:'partial1',state:'desktop_queued',text:'第一条'},
      {id:'partial2',state:'desktop_queued',text:'第二条'}]);await KhWorkbench.refreshCurrent()}""")
    panel.locator('summary').get_by_role('button', name='全部立即引导').click()
    expect(page.locator('#mobile-toast')).to_contain_text('已提交 1 条，其余消息仍在队列中')
    expect(panel.locator('summary')).to_contain_text('第二条')
    page.evaluate('window.partialBatch=false')

    page.evaluate("""async()=>{setParityQueue([{id:'single',state:'desktop_queued',text:'单条消息'}]);await KhWorkbench.refreshCurrent()}""")
    one_button = panel.locator('summary').get_by_role('button', name='立即引导')
    expect(one_button).to_be_visible()
    one_button.click()
    wait_until(page, "()=>queueActionsSeen.some(item=>item.action==='one')")
    assert page.evaluate("queueActionsSeen.find(item=>item.action==='one').id") == 'single'
    expect(panel).to_have_count(0)

    page.evaluate("""async()=>{setParityQueue([{id:'picture',state:'uncertain',text:'检查附件',
      imageRefs:[{ref:window.parityImageRef},{ref:window.parityImageRef+'2'}]}]);await KhWorkbench.refreshCurrent()}""")
    collapsed_gallery = panel.locator('summary .wb-queue-collapsed-gallery')
    expect(collapsed_gallery.locator('.wb-img-thumb:visible')).to_have_count(1)
    wait_until(page, '()=>queueImageLoads.includes(window.parityImageRef)')
    assert not page.evaluate("queueImageLoads.includes(window.parityImageRef+'2')"), 'collapsed queue fetched hidden images'
    collapsed_gallery.locator('[data-action=open-lightbox]').first.click()
    expect(page.get_by_role('dialog', name='图片放大预览')).to_be_visible()
    assert not panel.evaluate('el=>el.open'), 'opening the thumbnail must not toggle the queue'
    page.get_by_role('dialog', name='图片放大预览').get_by_role('button', name='关闭', exact=True).click()
    panel.locator('summary').click()
    wait_until(page, "()=>queueImageLoads.includes(window.parityImageRef+'2')")

    page.evaluate("""async()=>{useAntigravity();
      window.partialBatch=true;window.antigravityBatch=true;
      setParityQueue([{id:'ag1',state:'desktop_queued',origin:'desktop',text:'反重力第一条',reason:'已进入反重力等待队列，当前任务完成后自动发送'},
      {id:'ag2',state:'desktop_queued',origin:'desktop',text:'反重力第二条',reason:'已进入反重力等待队列，当前任务完成后自动发送'}]);await KhWorkbench.refreshCurrent()}""")
    if panel.evaluate('el=>el.open'):
        panel.locator('summary').click()
    expect(panel.locator('.wb-queue-compact-reason')).to_have_count(0)
    expect(panel.locator('.wb-queue-reason')).to_have_count(0)
    panel.locator('summary').get_by_role('button', name='全部立即发送').click()
    expect(page.locator('#mobile-toast')).to_contain_text('已提交 1 条，其余消息仍在队列中')
    expect(panel.locator('summary')).to_contain_text('反重力第二条')
    expect(panel.locator('.wb-queue-compact-reason')).to_have_count(0)
    print('PASS', skin, 'queue copy, guarded retry, pending lock and thread-scoped bulk action', flush=True)


if __name__ == '__main__':
    with sync_playwright() as manager:
        browser = manager.chromium.launch(channel='msedge', args=['--disable-gpu'])
        for skin in ('minimal', 'codex', 'wechat'):
            page = browser.new_page(viewport={'width': 360, 'height': 780}, reduced_motion='reduce')
            page.set_default_timeout(12000)
            verify(page, skin)
            page.close()
        browser.close()
