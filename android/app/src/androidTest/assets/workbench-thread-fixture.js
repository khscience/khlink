const thread = {id:'sample',backend:'codex',title:'12 KH Link（续）',status:'idle',model:'gpt-6.2-astra'};
const settings = window.qaSettings = {current:{model:thread.model,effort:'ultra',permissionMode:'full'},
  models:[{id:thread.model,label:'GPT-6.2-Astra',efforts:[{id:'ultra',label:'极致'}]}],
  permissionModes:[{id:'default',label:'默认权限'},{id:'full',label:'完全访问'}]};
const items = [];
function add(id, type, text, minute, extra={}) {
  items.push({id,type,text,order:items.length,createdAt:new Date(2026,10,30,23,minute).getTime(),...extra});
}
function commands(count,minute) {
  for (let i=0;i<count;i++) {
    const id = 'cmd-'+minute+'-'+i;
    add(id,'commandExecution','检查安装包 '+(i+1),minute,{status:'completed'});
    add(id+'-hidden','hidden','',minute);
    add(id+'-output','commandExecution','Script completed: 已核对',minute,{status:'completed'});
  }
}
add('user','userMessage','桌面端你自己安装好',28);
add('first','agentMessage','我会把刚验收的 Windows 0.3.10 安装到这台电脑上，装好后核对实际运行的桌面端和连接器版本。',28);
commands(18,28);
add('second','agentMessage','安装器第一次启动时提示无法写入临时文件，旧版仍在运行。我会把已校验的安装包复制到当前用户的本地目录，用可写的临时目录重试。',32);
commands(8,32);
add('final','agentMessage','已在这台电脑上安装并启动 **khLink 桌面端 0.3.10**。已确认实际运行的连接器为 **0.3.29**，中继连接正常。仅更新了本机，未向其他用户推送。',34);
window.usageLabel = '本轮 571.57 万 · 累计 117,088.99 万 · 整轮均速 22.4 Token/秒';
window.railCalls = [];
window.KhAndroid = {
 workbenchScope:()=> 'qa-conversation-chrome',
 setQuotaRail:(...v)=>railCalls.push(v),
 setUsageContext(raw) {
   const {revision,threads}=JSON.parse(raw);
   const stats=threads.some(t=>t.id==='sample' && t.rows.some(r=>r.id==='final')) ? {sample:{final:usageLabel}} : {};
   queueMicrotask(()=>KhWorkbench.acceptUsageFooters(revision,stats));
 },
 send(id,method,route,body) {
   if (route.includes('/events?')) return;
   let value={};
   if (route==='/workbench/bootstrap') value={threads:[thread],groups:[],seq:1};
   if (route.endsWith('/groups')) value={groups:[]};
   if (route.includes('/items?')) value={items};
   if (route.endsWith('/settings')) {
     if (method==='POST') Object.assign(settings.current,JSON.parse(body));
     value=settings;
   }
   queueMicrotask(()=>acceptWorkbench(id,true,JSON.stringify({value})));
 }
};
