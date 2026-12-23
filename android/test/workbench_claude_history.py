"""Visible Claude text, its timestamp/copy action, command summary and composer across phone themes."""
import sys

from playwright.sync_api import expect, sync_playwright

from workbench_latest_anchor import enter, split_view


VISIBLE_CLAUDE = r"""
threads[1].model='claude-opus-5-5';
threads[1].status='completed';
items.editor=[];
items.reviewer=[];
const at=new Date(2026,10,26,15,0).getTime();
window.visibleReport=['先核对输入字段 <draft> & "review"，保留原有换行。',
  "任务清单同步以后，逐一核对预览、复制与时间。".repeat(40),
  "备注：<em>原始标签</em> 应当保留。","验收末行『全文结束』。"].join('\n')+'\n\n';
const message=(id,type,text,minute)=>({id,type,text,status:'completed',order:items.reviewer.length,
  createdAt:at+minute*60_000});
items.reviewer.push(message('user','userMessage','请校对文案。',0));
items.reviewer.push(message('review','reasoning',visibleReport,7));
for(const [i,title] of ['校验标题','生成样张','核对导出'].entries())
  items.reviewer.push(message('cmd-'+i,'commandExecution',title,8+i));
items.reviewer.push(message('final','agentMessage','正文已定稿。',11));
const ordinary=window.testRequest;
window.testRequest=async(method,path,body)=>{
  if(path.endsWith('/settings'))return {models:[],current:{model:'claude-opus-5-5'}};
  if(path.includes('/timeline?')){
    const m=members[1];
    return {group,members:members.map((mem,i)=>({...mem,model:threads[i].model,status:threads[i].status})),
      entries:items.reviewer.map(v=>{
        const entry={id:'reviewer:'+v.id,...m,at:v.createdAt,order:v.order};
        if(v.type==='userMessage'||v.type==='agentMessage')return {...entry,kind:v.type==='userMessage'?'user':'agent',text:v.text};
        return {...entry,kind:'activity',text:'',item:v};
      })};
  }
  return ordinary(method,path,body);
};
"""


def verify(page, skin):
    enter(page, skin, VISIBLE_CLAUDE)
    page.evaluate("KhAndroid.copyText=text=>{window.copied=text}")
    report = page.evaluate('visibleReport')
    timestamp = '15:07'
    rail = page.locator('.wb-rail')
    rail.locator('[data-action=select-group][data-id=journal]').first.click()

    def check_history(reader):
        thought = reader.locator('.m-thought-text')
        expect(thought).to_have_count(1)
        assert thought.text_content() == report.rstrip(), 'Show every paragraph without adding blank rows above the timestamp.'
        assert thought.locator('em,draft').count() == 0, 'Text containing markup must be escaped.'
        assert thought.evaluate("e=>getComputedStyle(e).whiteSpace") == 'pre-wrap'
        assert thought.evaluate("e=>getComputedStyle(e).fontStyle") == 'italic'
        foot = thought.locator('xpath=ancestor::article[1]')
        expect(foot.locator('.m-handoff-action')).to_have_count(0)
        page.evaluate("window.copied=null")
        if skin == 'wechat':
            mark = foot.locator('xpath=preceding-sibling::*[contains(@class,"wx-time")][1]')
            expect(mark).to_contain_text(timestamp)
            thought.dispatch_event('contextmenu')
            page.locator('[data-msg-act=copy]').click()
        else:
            expect(foot.locator('.m-time')).to_contain_text(timestamp)
            foot.get_by_role('button',name='复制这条消息').click()
        assert page.evaluate('window.copied') == report
        span = reader.locator('.m-process')
        expect(span).to_have_count(1)
        expect(span.locator('summary').first).to_contain_text('3 条命令')
        expect(span).not_to_contain_text('验收末行')
        expect(span).not_to_contain_text('正文已定稿')
        expect(reader.get_by_text('正文已定稿。', exact=True)).to_have_count(1)

    check_history(page.locator('#wb-stream'))
    if skin != 'wechat':
        expect(page.locator('#wb-stream .m-agent-head')).to_have_count(1)
    split_view(page,skin)
    page.evaluate("KhMobileWorkbench.goToMember('reviewer')")
    member = page.locator('.wb-split-col').filter(has=page.locator('[data-reader=reviewer]'))
    expect(page.locator('[data-reader=editor] .m-thought-text')).to_have_count(0)
    check_history(member.locator('[data-reader=reviewer]'))
    member.locator('[data-action=select-thread][data-id=reviewer]').click()
    check_history(page.locator('#wb-stream'))
    expect(page.locator('#wb-composer-input')).to_have_attribute('placeholder','和 Claude 一起工作')
    expect(page.locator('#wb-composer-bar .wb-cbar-model-name')).to_contain_text('Claude · Opus 5.5')
    print('PASS',skin,'visible multiline Claude text and copy, command summary, merged/split/open and model',flush=True)


if __name__ == '__main__':
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch(channel='msedge',args=['--disable-gpu'])
        for theme in sys.argv[1:] or ('minimal','codex','wechat'):
            page = browser.new_page(viewport={'width':370,'height':800},is_mobile=True,has_touch=True)
            verify(page,theme)
            page.close()
        browser.close()
