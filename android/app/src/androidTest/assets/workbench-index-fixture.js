// Offline sample rows for the mobile index. Navigation and search still run in the actual app.
(() => {
  const now = Date.now();
  const titles = [
    ['review', 'codex', '复核桌面端安装流程'],
    ['svg', 'claude', 'SVG 动画预览'],
    ['sync', 'antigravity', '手机与桌面消息同步'],
    ['docs', 'hermes', '整理项目更新说明'],
    ['draft', 'codex', '草稿保存与恢复'],
    ['release', 'claude', '发布前的界面检查'],
    ['usage', 'codex', '用量统计与响应速度'],
  ];
  const threads = titles.map(([id,backend,title],i)=>({
    id,backend,title,cwd:'I:/khLink',status: i===0?'running':'idle',model:'gpt-6.2-astra',
    updatedAt:now-(i+1)*250000,createdAt:now-(i+1)*450000
  }));
  for(let i=0;i<24;i++) threads.push({...threads[3], id:'history-'+i,
    title:'第 '+(24-i)+' 期更新记录',updatedAt:now-86400000*(i+1)});
  const groups = [
    {id:'animation',name:'SVG 动画协作',mode:'teamwork',updatedAt:now-300000},
    {id:'todo',name:'待办清单 · 第二期',mode:'supervisor',updatedAt:now-680000},
    {id:'app',name:'桌面端验收',mode:'parallel',updatedAt:now-950000},
  ].map(g=>({...g,members:[
    {role:'实现',threadId:'svg',backend:'claude',status:'idle'},
    {role:'验收',threadId:'review',backend:'codex',status:'idle'}
  ]}));
  function serve(route) {
    if(route.includes('/events?')) return new Promise(()=>{});
    if(route.endsWith('/bootstrap')) return {threads, groups, seq:1};
    if(route.endsWith('/groups')) return {groups};
    if(route.endsWith('/attachments')) return {kind:'image',path:'fixture/验收截图.png',name:'验收截图.png'};
    if(route.includes('/items?')) return {items:[]};
    if(route.includes('/timeline?')) {
      const group=groups.find(g=>route.includes('/'+g.id+'/'));
      const entries=[
        {id:'intro',kind:'user',role:'实现',threadId:'svg',backend:'claude',text:'帮我复核移动端动画的验收流程。',at:now-280000},
        {id:'plan',kind:'agent',role:'实现',threadId:'svg',backend:'claude',text:'已整理首屏显示、动画播放和重新打开三个检查项。',at:now-210000},
        {id:'review-notes',kind:'agent',role:'验收',threadId:'review',backend:'codex',text:'真机上已核对字体、颜色和横向布局，接下来复核键盘弹出后的按钮位置。',at:now-160000},
      ];
      return {group,members:group.members,entries};
    }
    return {};
  }
  request = async (method,route) => serve(route);
  for(const id of Array.from(requests.keys())) acceptWorkbench(id,true,JSON.stringify({value:{threads,groups,seq:1}}));
  KhWorkbench.reload();
})()
