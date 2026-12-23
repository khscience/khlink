"""Exercise history reads through a connector restart while keeping the reader and composer usable."""
from pathlib import Path
from playwright.sync_api import sync_playwright, expect
root=Path(__file__).resolve().parents[2]
with sync_playwright() as pw:
    browser=pw.chromium.launch(channel='msedge')
    page=browser.new_page(viewport={'width':1100,'height':760})
    page.add_init_script("""window.failure=0;window.reads=[];window.writes=[];
      const threads=['a','b'].map(id=>({id,title:'会话'+id,backend:'codex',status:'idle',updatedAt:1}));
      window.__TAURI__={app:{getVersion:async()=>''},event:{listen:async()=>()=>{}},core:{invoke:async(cmd,args={})=>{
        if(cmd!=='workbench_request')return {};
        const p=args.route;
        if(args.method!=='GET'){writes.push(p);return {}}
        if(p==='/workbench/bootstrap')return {threads,groups:[],workspace:'I:/qa',storageScope:'test',seq:1};
        if(p==='/workbench/threads')return {threads};
        if(p.includes('/items?')){
          reads.push(p);if(failure-->0)throw Error('无法连接本机连接器工作台：error sending request for url (http://127.0.0.1:14448/...)');
          const id=p.split('/')[3], old=p.includes('before=');
          return {items:[{id:id+(old?'old':'now'),order:old?2:12,type:'agentMessage',text:(old?'更早消息':'当前内容')+id}],hasMore:!old}
        }
        return {};
      }}};
      const delay=window.setTimeout.bind(window);
      window.setTimeout=(cb,ms,...args)=>delay(cb,[600,1500,3000,6000,10000].includes(ms)?100:ms,...args);
    """)
    page.goto((root/'kh-link-desktop/src/index.html').as_uri())
    page.evaluate("KhProfiles.navigate('workbench')")
    page.locator('[data-action="select-thread"][data-id="a"]').first.click()
    stream=page.locator('#wb-stream')
    expect(stream).to_contain_text('当前内容a')
    composer=page.locator('#wb-composer-input');composer.fill('还没发送')
    page.evaluate("failure=2;reads=[];void KhWorkbench.selectThread('a')")
    expect(stream).to_contain_text('正在重新连接电脑')
    expect(stream).to_contain_text('当前内容a')
    expect(composer).to_have_value('还没发送')
    page.wait_for_function("reads.length===3 && !document.querySelector('#wb-stream')?.textContent.includes('正在重新连接电脑')")
    assert '127.0.0.1' not in page.locator('body').inner_text()
    page.evaluate("failure=6;reads=[]")
    stream.locator('[data-action="load-more"]').click()
    retry=stream.locator('[data-action="retry-thread"]')
    expect(retry).to_be_visible()
    expect(stream).to_contain_text('当前内容a')
    retry.click();expect(stream).to_contain_text('更早消息a')
    assert all('before=12' in s for s in page.evaluate('reads'))
    page.evaluate("failure=1;reads=[];void KhWorkbench.selectThread('a')")
    expect(stream).to_contain_text('正在重新连接电脑')
    reads_before_switch=page.evaluate("""() => {
      const count=reads.filter(x=>x.includes('/a/')).length;
      document.querySelector('[data-action="select-thread"][data-id="b"]').click();
      return count;
    }""")
    expect(stream).to_contain_text('当前内容b')
    page.wait_for_timeout(250)
    expect(stream).not_to_contain_text('当前内容a')
    assert page.evaluate("reads.filter(x=>x.includes('/a/')).length") == reads_before_switch
    assert not page.evaluate("writes.filter(x=>x==='/workbench/command')")
    print('PASS transient reads, retained draft/history, earlier-page retry, thread switch and no write replay', flush=True)
    browser.close()
