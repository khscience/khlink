"""On the phone a Codex question looks and stays as in the native conversation, under any title length."""
import json
import os

from playwright.sync_api import expect, sync_playwright

from workbench_latest_anchor import enter, wait_until

LONG = '帮我看看“图片测试”文件夹里的几张图片，挑一张最适合做封面的，再说说为什么不选另外几张，最后把结果写进说明'
FIXTURE = """
threads[0].title=%s;
const ask=(call,question,options)=>({id:JSON.stringify(['request_user_input_async',call,0]),question,options});
const done=ask('call-1','封面用哪张？',['画家横版','夜景竖版']);
const open=ask('call-2','标题放在哪边？',['左边','右边，靠近人物，避开高光的部分，这样在小屏上也能看清']);
const put=(id,type,extra)=>{const n=++serial;items.editor.push({id,type,text:'',createdAt:n,order:n,...extra})};
put('q1','codexQuestion',{text:done.question,questions:[done]});
put('a1','userMessage',{text:'<send_user_message_question_reply>\\n'+JSON.stringify([{questionItemId:done.id,question:done.question,answer:'画家横版'}])+'\\n</send_user_message_question_reply>'});
append('editor','agentMessage','好，用画家横版。');
put('q0','codexQuestion',{text:'要加水印吗？'});
put('q2','codexQuestion',{text:open.question,questions:[open]});
questions.editor={kind:'question',async:true,canSkip:true,questions:[open]};
window.questionPackets=[];
const plain=window.testRequest;
window.testRequest=async(method,path,body)=>{
  if(path==='/workbench/command'&&body.action==='turn.steer'){questionPackets.push(body);return {result:{accepted:true}}}
  return plain(method,path,body);
};
""" % json.dumps(LONG)


def verify(browser, skin):
    page = browser.new_page(viewport={'width': 412, 'height': 900}, is_mobile=True, has_touch=True, reduced_motion='reduce')
    enter(page, skin, FIXTURE)
    page.locator('.wb-rail [data-action=select-thread][data-id=editor]').first.click()
    box = lambda target: target.bounding_box()

    card = page.locator('#wb-t-tray [data-q-card]')
    expect(card).to_contain_text('Codex 在问你')
    expect(card).to_contain_text('不影响任务继续执行')
    # The title gives way to the buttons at its sides.
    back, more, title = (box(page.locator(s)) for s in ('#mobile-back', '#mobile-more', '#mobile-head-title'))
    assert back['x'] >= 0 and more['x'] + more['width'] <= 412, (back, more)
    assert title['x'] >= back['x'] + back['width'] - 1 and title['x'] + title['width'] <= more['x'] + 1, (back, title, more)

    # The card is in view already: nothing floats over the conversation to point at it.
    expect(page.locator('#wb-body-slot .wb-latest-anchor')).to_be_hidden()
    model = page.locator('.wb-cbar-model')
    if skin == 'minimal':
        # The model sits beside the connection, on the title bar's second row, and opens its picker from there.
        state, spot, head = box(page.locator('#mobile-head-sub')), box(model), box(page.locator('.mobile-head'))
        assert spot['x'] >= state['x'] + state['width'] and spot['y'] + spot['height'] <= head['y'] + head['height'] + 1, (state, spot, head)
        assert abs(spot['y'] + spot['height'] / 2 - state['y'] - state['height'] / 2) <= 1.5, (state, spot)
        model.click()
        expect(page.locator('.wb-cpop')).to_be_visible()
        page.mouse.click(200, 250)
        expect(page.locator('.wb-cpop')).to_be_hidden()

    # Options are full-width rows one under the other; an own answer is a tap away.
    first, second = (box(card.locator('.wb-q-opt').nth(i)) for i in (0, 1))
    assert first['x'] == second['x'] and first['width'] == second['width'] > 200 and second['y'] >= first['y'] + first['height'], (first, second)
    expect(card.locator('.wb-question-custom')).to_be_hidden()
    expect(card.get_by_role('button', name='跳过')).to_be_visible()

    # The answered question keeps its card, and the answer reads as text.
    record = page.locator('#wb-stream .wb-interact-card.is-record')
    expect(record).to_have_count(2)
    # An older connector sends the wording alone.
    expect(record.last).to_contain_text('要加水印吗？')
    expect(record.last).to_contain_text('没有回答')
    record = record.first
    expect(record).to_contain_text('已回答：画家横版')
    expect(page.locator('#wb-stream .is-user .wb-msg-bubble').last).to_have_text('回答：画家横版')
    bubble, kept, live = box(page.locator('#wb-stream .is-agent .wb-msg-bubble').last), box(record), box(card)
    assert abs(kept['x'] - live['x']) <= 1 and abs(kept['width'] - live['width']) <= 1, (kept, live)
    assert abs(live['x'] - bubble['x']) <= (4 if skin == 'wechat' else 16), (live, bubble)
    if os.environ.get('SHOTS'):
        page.screenshot(path=f"{os.environ['SHOTS']}/question-{skin}.png")

    card.get_by_role('button', name='其他回答…').click()
    custom = card.locator('.wb-question-custom')
    expect(custom).to_be_focused()
    # The keyboard halves the page: the field being typed in stays in view.
    page.set_viewport_size({'width': 412, 'height': 480})
    page.wait_for_timeout(500)
    field, tray, bar = box(custom), box(page.locator('#wb-t-tray')), box(page.locator('.wb-composer-wrap'))
    assert field['y'] >= tray['y'] and field['y'] + field['height'] <= min(tray['y'] + tray['height'], bar['y']) + 1, (field, tray, bar)
    page.set_viewport_size({'width': 412, 'height': 900})
    custom.fill('中间')
    card.get_by_role('button', name='提交', exact=True).click()
    wait_until(page, '()=>questionPackets.length===1')
    packet = page.evaluate('questionPackets[0]')
    assert packet['action'] == 'turn.steer' and '"answer":"中间"' in packet['args']['text'], packet
    page.close()
    print('PASS', skin, 'title bar, open question and answered question', flush=True)


if __name__ == '__main__':
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch(channel='msedge', args=['--disable-gpu'])
        for skin in ('wechat', 'minimal', 'codex'):
            verify(browser, skin)
        browser.close()
