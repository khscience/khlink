const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { ready, encryptJson } = require('../src/crypto');
const { DirectHistory } = require('../src/direct-history');
const { WorkbenchApi, sanitizePrefs, buildHandoffPrompt, buildForkContextPrompt } = require('../src/workbench-api');
const { MobileWorkbench } = require('../src/mobile-workbench');
const unpack = (reply) => reply?.gzip ? JSON.parse(require('node:zlib').gunzipSync(Buffer.from(reply.gzip, 'base64'))) : reply?.value;
const { publicAttachments } = require('../src/attachment-privacy');
const { Connector } = require('../src/connector');

test('an expired approval never reports a successful action to the workbench', async () => {
  const wb = new WorkbenchApi({ config: {}, resolveApproval: () => false });
  await assert.rejects(wb.dispatchCommand({ action: 'approval.resolve', threadId: 'chat', args: { backend: 'codex', rpcId: 7 } }),
    error => error.delivery === 'not_sent' && /请求已结束/.test(error.message));
});

function makeKey() {
  return crypto.randomBytes(32).toString('base64');
}

test('group history pages use separate member cursors and reach beyond 300 messages', async t => {
  await ready();
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'kh-group-history-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const key=crypto.randomBytes(32), config={accountKey:key,deviceId:'local'};
  const history=new DirectHistory(path.join(dir,'history'),config);
  const wb=new WorkbenchApi({config,directHistory:history},{configDir:dir});
  for (const thread of ['a','b']) {
    const items=Array.from({length:365},(_,i)=>({id:thread+'-'+i,order:i+1,createdAt:1000+i*2+(thread==='b'?1:0),
      ...encryptJson(key,'history.item',thread,thread+'-'+i,{type:'agentMessage',text:thread+' '+i,createdAt:1000+i*2+(thread==='b'?1:0)})}));
    await history.put('/api/v2/history/threads/'+thread+'/items',{items});
  }
  const group=wb.createGroup({name:'分页',members:[{threadId:'a'},{threadId:'b'}]});
  const latest=await wb.groupTimeline(group.id,{limitPerMember:20});
  assert.equal(latest.historyPage,false);
  assert.deepEqual(latest.members.map(m=>[m.oldestOrder,m.latestOrder,m.hasMore]),[[346,365,true],[346,365,true]]);
  let decoded=0;
  const normalize=wb.desktopHistoryMessage.bind(wb);
  wb.desktopHistoryMessage=value=>{decoded++;return normalize(value)};
  const onlyA=await wb.groupTimeline(group.id,{limitPerMember:20,beforeByThread:{a:346}});
  assert.equal(decoded,20); // No re-reading the 40 latest items or the other member.
  assert.equal(onlyA.historyPage,true);
  assert.deepEqual(onlyA.members.map(m=>[m.threadId,m.oldestOrder,m.latestOrder]),[['a',326,345]]);
  assert.ok(onlyA.entries.every(e=>e.threadId==='a'));
  let before=onlyA.members[0].oldestOrder, count=40, pages=1;
  while (before>1) {
    const page=await wb.groupTimeline(group.id,{limitPerMember:20,beforeByThread:{a:before}});
    assert.ok(page.members[0].oldestOrder<before);
    count+=page.entries.length; pages++;
    before=page.members[0].oldestOrder;
    if (!page.members[0].hasMore) break;
  }
  assert.equal(count,365);
  assert.ok(pages>15);
  await assert.rejects(wb.groupTimeline(group.id,{beforeByThread:{other:2}}),/分页参数/);
  await assert.rejects(wb.groupTimeline(group.id,{beforeByThread:{a:'2'}}),/分页参数/);
  const url=new URL('/workbench/groups/'+group.id+'/timeline?detail=1&limit=20&before='+encodeURIComponent(JSON.stringify({b:346})), 'http://localhost');
  const viaRoute=await wb.routeRequest('GET',url,async()=>({}));
  assert.equal(viaRoute.historyPage,true);
  assert.equal(viaRoute.members[0].threadId,'b');
  const phone=new MobileWorkbench(wb);
  const throughPhone=await phone.handle('paired-phone',{method:'GET',route:url.pathname+url.search,claudeEnabled:true});
  assert.equal(unpack(throughPhone).historyPage,true);
  assert.deepEqual(unpack(throughPhone).members.map(m=>m.threadId),['b']);
});

test('Claude background questions keep their request ID and resolve only the correct thread', () => {
  const wb = new WorkbenchApi({config:{}});
  const question = {backend:'claude',requestId:'same-id',method:'claude/ask_user_question',
    request:{type:'question',questions:[{question:'去哪？',options:[{label:'公园'},{label:'湖边'}]}]}};
  wb.onConnectorEmit('approval.request','a',question);
  wb.onConnectorEmit('approval.request','b',question);
  assert.deepEqual([...wb.liveApprovals.values()].map(a=>[a.threadId,a.rpcId]),[['a','same-id'],['b','same-id']]);
  wb.onConnectorEmit('approval.resolved','a',{rpcId:'same-id'});
  assert.deepEqual([...wb.liveApprovals.values()].map(a=>a.threadId),['b']);
});

test('Claude background semantic answers preserve all selected and custom replies', () => {
  const owner=Object.create(Connector.prototype), calls=[], events=[];
  owner.claude={sessions:new Map([['a',{pendingApprovals:new Map([['q',{input:{questions:[{question:'去哪？'},{question:'时间？'}]}}]])}]]),
    answerQuestion:(...args)=>{calls.push(args);return true;}};
  owner.emit=(...args)=>events.push(args);
  const base={backend:'claude',threadId:'a',requestId:'q'};
  assert.equal(owner.resolveApproval({...base,semanticAnswer:{answers:{'去哪？':{selected:['公园']}}}}),false);
  assert.equal(calls.length,0);
  assert.equal(owner.resolveApproval({...base,semanticAnswer:{answers:{'去哪？':{selected:['公园'],customText:'湖边'},'时间？':{selected:[],customText:'下午'}}}}),true);
  assert.deepEqual(calls[0],['a','q',{'去哪？':'公园、湖边','时间？':'下午'}]);
  assert.equal(events[0][0],'approval.resolved');assert.equal(events[0][2].rpcId,'q');
});

test('a Codex question in history keeps what was asked, so the phone can show its answer', async t => {
  await ready();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kh-wb-question-'));
  t.after(() => fs.rmSync(dir, { recursive:true, force:true }));
  const key = crypto.randomBytes(32), config = {accountKey:key,deviceId:'local'};
  const history = new DirectHistory(path.join(dir,'hist'),config);
  const wb = new WorkbenchApi({config,directHistory:history,threadBackendId:() => 'codex'},{configDir:dir});
  const questions = [{id:JSON.stringify(['request_user_input_async','call-1',0]),question:'封面用哪张？',options:['横版','竖版']}];
  await history.put('/api/v2/history/threads/a/items',{items:[['q',{type:'codexQuestion',text:'封面用哪张？',questions}],['m',{type:'agentMessage',text:'好'}]]
    .map(([id,val],i)=>({id,order:i+1,createdAt:i+1,...encryptJson(key,'history.item','a',id,val)}))});
  const {items} = await wb.readLocalItems('a');
  assert.deepEqual(items[0].questions,questions);
  assert.equal('questions' in items[1],false);
});

test('Claude next-step cards survive short pages and can only reply to the current exact choice', async t => {
  await ready();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kh-wb-next-step-'));
  t.after(() => fs.rmSync(dir, { recursive:true, force:true }));
  const key = crypto.randomBytes(32), config = {accountKey:key,deviceId:'local'};
  const history = new DirectHistory(path.join(dir,'hist'),config);
  const calls = [];
  let finish;
  const connector = {config,directHistory:history,threadBackendId:id=>id === 'a' ? 'claude' : 'codex',
    command: payload => { calls.push(payload); return new Promise(resolve => { finish = resolve; }); }};
  const wb = new WorkbenchApi(connector,{configDir:dir});
  history.onItemsWritten = (id,count) => wb.onHistoryWritten(id,count);
  const write = entries => history.put('/api/v2/history/threads/a/items',{items:entries.map(([id,order,val])=>
    ({id,order,createdAt:order,...encryptJson(key,'history.item','a',id,val)}))});
  const step = {recap:'已完成核对',ask:'接下来怎么做？',actions:[{label:'稍后',message:'先等等。'}],blocked:true};
  await write([['user',1,{type:'userMessage',text:'请检查'}],['box',2,{type:'claudeWrapUp',status:'completed',nextStep:step}],
    ...Array.from({length:25},(_,i)=>['closing-'+i,i+3,{type:'agentMessage',text:'已完成。'}])]);
  const group=wb.createGroup({name:'卡片',members:[{threadId:'a',role:'甲',backend:'claude'},{threadId:'b',role:'乙',backend:'codex'}]});
  const page=await wb.readLocalItems('a',{limit:1});
  assert.equal(page.items[0].id,'closing-24');
  assert.deepEqual(page.nextSteps.map(x=>x.id),['box']);
  const timeline=await wb.groupTimeline(group.id,{limitPerMember:20});
  assert.deepEqual(timeline.members[0].nextSteps.map(x=>x.id),['box']);
  const card=timeline.entries.find(e=>e.kind==='nextStep');
  assert.equal(card.threadId,'a');assert.deepEqual(card.item.nextStep.actions,step.actions);
  const id='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const args={backend:'claude',itemId:'box',actionIndex:0,choice:'稍后',feedback:'先等等。',requestId:id,driverMode:'background'};
  await assert.rejects(wb.dispatchCommand({action:'workbench.claude.nextStep',threadId:'a',args:{...args,feedback:'错误答案'}}),/提问已变化/);
  assert.equal(calls.length,0);
  const pending=wb.dispatchCommand({action:'workbench.claude.nextStep',threadId:'a',args});
  for (let i=0;i<20 && !finish;i++) await new Promise(r=>setTimeout(r,10));
  assert.equal(calls.length,1);assert.equal(calls[0].args.text,'先等等。');
  assert.equal(calls[0].args.driverMode,'background');
  await assert.rejects(wb.dispatchCommand({action:'workbench.claude.nextStep',threadId:'a',args:{...args,requestId:'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'}}),/已提交/);
  finish({accepted:true});await pending;
  await write([['next-user',30,{type:'userMessage',text:'已回复'}]]);
  assert.deepEqual((await wb.readLocalItems('a',{limit:1})).nextSteps,[]);
  await assert.rejects(wb.dispatchCommand({action:'workbench.claude.nextStep',threadId:'b',args}),/不属于 Claude/);
});

test('a group and a short history page retain their current turn checklist across polling, new turns and same-id updates', async t => {
  await ready();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kh-list-tail-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const key = crypto.randomBytes(32);
  const config = { accountKey: key, deviceId: 'local' };
  const history = new DirectHistory(path.join(dir, 'hist'), config);
  const wb = new WorkbenchApi({config, directHistory: history}, {configDir: dir});
  history.onItemsWritten = (thread, count) => wb.onHistoryWritten(thread, count);
  const write = (thread, entries) => history.put('/api/v2/history/threads/' + thread + '/items', {
    items: entries.map(([id, order, val]) => ({ id, order, createdAt: order, ...encryptJson(key, 'history.item', thread, id, val) })),
  });
  const card = status => ({type: 'claudeTaskList', taskList: {steps: [{content:'核对', status}]}});
  const result = {type: 'agentMessage', text: '进展'};
  await write('a', [['ask',1,{type:'userMessage',text:'核对'}],['list',2,card('in_progress')],...Array.from({length:30},(_,i)=>['text-'+i,i+3,result])]);
  await write('b', [['ask',1,{type:'userMessage',text:'阅读'}],['prose',2,{type:'plan',text:'叙述性的计划'}],['last',3,result]]);
  const group = wb.createGroup({name:'列表',members:[{threadId:'a',role:'甲',backend:'claude'},{threadId:'b',role:'乙',backend:'codex'}]});
  const page = await wb.readLocalItems('a',{limit:1});
  assert.deepEqual(page.items.map(i=>i.id),['text-29']);
  assert.equal(page.taskList.id,'list');
  assert.equal((await wb.groupTimeline(group.id,{limitPerMember:20})).members[0].taskList.id,'list');
  const timeline = await wb.groupTimeline(group.id,{limitPerMember:80});
  assert.equal(timeline.members[1].taskList,null);
  const entry = timeline.entries.find(e => e.kind==='taskList');
  assert.equal(entry.id,'a:list');
  assert.deepEqual(entry.item.raw.taskList.steps,card('in_progress').taskList.steps);
  let decoded = 0;
  const desktopHistoryMessage = wb.desktopHistoryMessage.bind(wb);
  wb.desktopHistoryMessage = value => { decoded++; return desktopHistoryMessage(value); };
  await wb.readLocalItems('a',{limit:1});
  await wb.readLocalItems('b',{limit:1});
  assert.equal(decoded, 2); // Only the requested rows, including for the member with no list.
  await write('a',[['list',2,card('completed')]]);
  assert.equal((await wb.readLocalItems('a',{limit:1})).taskList.raw.taskList.steps[0].status,'completed');
  await write('a',[['new',40,{type:'userMessage',text:'下一轮'}],['reply',41,result]]);
  assert.equal((await wb.readLocalItems('a',{limit:1,before:5})).taskList,null);
  assert.equal((await wb.groupTimeline(group.id,{limitPerMember:80})).entries.filter(e=>e.kind==='taskList').length,1);
  const visible = '单对话可见的思考摘要。\n' + '保留完整段落。'.repeat(80);
  const stdout = '命令输出没有进群'.repeat(2000);
  await write('a',[['think',42,{type:'reasoning',text:visible}],['cmd',43,{type:'commandExecution',title:'运行命令',text:stdout,output:stdout}]]);
  const detailed = await wb.groupTimeline(group.id);
  const activities = detailed.entries.filter(e=>e.kind==='activity');
  assert.deepEqual(activities.map(e=>e.item.type),['reasoning','commandExecution']);
  assert.equal(activities[0].item.text,visible);
  assert.equal(activities[1].item.text,'运行命令');
  assert.ok(!JSON.stringify(activities).includes(stdout));
  assert.ok(!('raw' in activities[0].item));
  const legacy = await wb.groupTimeline(group.id,{limitPerMember:80,detail:false});
  assert.ok(!legacy.entries.some(e=>e.kind==='activity' || e.kind==='taskList'));
});

test('queue image previews use active thread membership and the verified upload store', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kh-wb-queue-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9WGYo9AAAAAASUVORK5CYII=';
  const row = { id: 'qa:图片', threadId: 'first', state: 'desktop_queued', attachments: [] };
  const connector = { config: {}, followups: { get: id => id === row.id ? row : null },
    phoneQueueItems: () => [{ ...row, attachments: publicAttachments(row.attachments) }] };
  const wb = new WorkbenchApi(connector, { configDir: dir });
  const picture = await wb.saveAttachment({ name: '图片.png', dataUrl: png });
  row.attachments = [{ name: '说明.txt' }, picture];
  const group = wb.createGroup({ name: '双成员', members: [{ threadId: 'first' }, { threadId: 'other' }] });
  const [first, second] = (await wb.groupTimeline(group.id)).members;
  assert.equal(first.followups.length, 1);
  assert.deepEqual(second.followups, []);
  const { ref, index } = first.followups[0].imageRefs[0];
  assert.equal(index, 1);
  assert.ok(!JSON.stringify(first.followups).includes(dir) && !JSON.stringify(first.followups).includes('base64,'));
  const read = (threadId = 'first') => wb.readImage({ threadId, ref });
  assert.equal(read().dataUrl, png);
  assert.throws(() => read('other'), /当前队列/);
  assert.throws(() => wb.readImage({threadId:'first',ref:ref.replace(/:1$/, ':0')}), /当前队列/);
  const copy = { ...picture, path: path.join(dir, 'outside.png') };
  fs.copyFileSync(picture.path, copy.path);
  row.attachments[1] = copy;
  assert.throws(() => read(), /重新添加/);
  const notAnImage = await wb.saveAttachment({ name:'假的.png', dataUrl:'data:text/plain;base64,bm8=' });
  row.attachments[1] = notAnImage;
  assert.throws(() => read(), /图片格式/);
  row.attachments[1] = { name:'图片.png', attachmentId:'registered', mimeType:'image/png' };
  connector.attachmentStore = {resolve(id,threadId) {
    assert.deepEqual([id,threadId], ['registered','first']); return picture;
  }};
  assert.equal(read().dataUrl, png);
  row.state = 'started';
  assert.throws(() => read(), /当前队列/);
  assert.deepEqual(wb.queueItemsForThread('first'), []);
  Object.assign(row, { origin:'desktop', state:'desktop_queued', attachments:[], text:`看看图\n[附件「图片.png」已保存在：${picture.path}]` });
  const mirrored = wb.queueItemsForThread('first')[0];
  assert.equal(mirrored.text, '看看图');
  assert.equal(wb.readImage(mirrored.imageRefs[0]).dataUrl, png);
});

test('Claude desktop image-only queue resolves the originating receipt without exposing its path', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kh-wb-claude-queue-image-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9WGYo9AAAAAASUVORK5CYII=';
  const requestId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const owner = Object.create(Connector.prototype);
  owner.config = {};
  owner._claudeQueues = new Map();
  owner.claudeThreads = new Map([['first', { desktopQueue: [{ id: 'dq-1', requestId,
    state: 'desktop_queued', origin: 'desktop', text: '' }] }]]);
  const wb = new WorkbenchApi(owner, { configDir: dir });
  const picture = await wb.saveAttachment({ name: '图片.png', dataUrl: png });
  owner.sendReceipts = { get: id => id === requestId ? { backend: 'claude', threadId: 'first', attachments: [picture] } : null };
  owner.phoneQueueItems = threadId => owner.claudeQueueItems(threadId);
  const [item] = wb.queueItemsForThread('first');
  assert.equal(item.requestId, requestId);
  assert.ok(!JSON.stringify(item).includes(dir));
  assert.equal(wb.readImage({ threadId: 'first', ref: item.imageRefs[0].ref }).dataUrl, png);
  assert.throws(() => wb.readImage({ threadId: 'other', ref: item.imageRefs[0].ref }), /当前队列/);
});

test('independent relay and decision edits merge across clients holding the same old snapshot', () => {
  const wb = new WorkbenchApi({ config: {} });
  const g = wb.createGroup({ name: '编辑测试', members: [{threadId:'a'},{threadId:'b'}] });
  const make = id => ({id,fromThreadId:'a',toThreadId:'b',promptTemplate:id,enabled:true});
  for (const id of ['one','two']) {
    const rule = make(id);
    wb.updateGroup(g.id, { relays:[rule], relayChange:{ action:'add', rule } });
  }
  assert.deepEqual(g.relays.map(r => r.id), ['one','two']);
  wb.updateGroup(g.id, { relays:[], relayChange:{action:'delete',id:'one'} });
  wb.updateGroup(g.id, { relays:[make('one'),make('two')], relayChange:{action:'set',id:'two',enabled:false} });
  assert.deepEqual(g.relays.map(r => [r.id,r.enabled]), [['two',false]]);
  for (const value of ['甲','乙']) wb.updateGroup(g.id,{ decisions:[value], decisionChange:{action:'add',value} });
  assert.deepEqual(g.decisions,['甲','乙']);
  wb.updateGroup(g.id,{decisions:[],decisionChange:{action:'delete',value:'甲',index:0}});
  wb.updateGroup(g.id,{decisions:['甲'],decisionChange:{action:'delete',value:'乙',index:1}});
  assert.deepEqual(g.decisions,[]);
});

test('event cursors from a previous connector or an expired buffer prompt a fresh snapshot', async () => {
  const wb = new WorkbenchApi({config:{}});
  assert.equal((await wb.waitEvents(37)).reset, true);
  for (let i=0; i<402; i++) wb.pushEvent('thread.status','t',{status:'running'});
  const stale = await wb.waitEvents(1);
  assert.equal(stale.events[0].type,'reconnected');
  assert.equal(stale.seq,402);
  const recent = await wb.waitEvents(401);
  assert.equal(recent.events[0].seq,402);
  assert.equal(recent.reset,undefined);
});

test('a declined dispatch does not block reports from the members who received work', async () => {
  const wb = new WorkbenchApi({config:{}, handleCommand: async ({threadId}) => {
    return threadId === 'declined' ? {accepted:false,delivery:'not_sent'} : {accepted:true};
  }});
  const members=['lead','active','declined'].map(threadId=>({threadId,backend:'codex',role:threadId}));
  const g=wb.createGroup({name:'report',mode:'supervisor',supervisorId:'lead',members});
  const plan=wb.addCard(g,{type:'dispatch',fromRole:'lead',fromThreadId:'lead',items:
    members.slice(1).map(m=>({toThreadId:m.threadId,text:'检查'}))},'dispatch');
  const delivery=await wb.resolveRelaySuggestion(g.id,plan.id,{approve:true});
  assert.equal(delivery.results.filter(r=>r.ok).length,1);
  assert.deepEqual([...wb.rounds.get(g.id).outstanding],['active']);
  wb.onSupervisorTurn(g,g.members[1],'已完成检查');
  assert.equal(g.pendingRelays.find(c=>c.type==='report').items[0].fromThreadId,'active');
  const summary=await wb.requestHandoffSummary(g.id, {fromThreadId:'declined',toThreadId:'active'});
  assert.equal(summary.ok,false);
  assert.equal(wb.pendingSummaries.has('declined'),false);
});

test('removing the last outstanding worker leaves a report for the members who already replied', () => {
  const wb = new WorkbenchApi({config:{}});
  const members = ['lead','done','left'].map(threadId=>({threadId,backend:'codex',role:threadId}));
  const g = wb.createGroup({name:'成员变更',mode:'supervisor',supervisorId:'lead',members});
  wb.rounds.set(g.id,{round:1,outstanding:new Set(['left']),replies:new Map([['done','已完成']])});
  wb.updateGroup(g.id,{members:members.slice(0,2)});
  const report = g.pendingRelays.find(card=>card.type==='report');
  assert.deepEqual(report.items.map(item=>item.fromThreadId),['done']);
  wb.updateGroup(g.id,{supervisorId:'done'});
  assert.equal(g.pendingRelays.length,0);
  assert.equal(wb.rounds.has(g.id),false);
});

test('workbench preferences default to Codex background, CC foreground, and auto-minimize', () => {
  const p = sanitizePrefs({});
  assert.equal(p.codexMode, 'background');
  assert.equal(p.claudeMode, 'foreground');
  assert.equal(p.autoMinimizeForeground, true);
  assert.equal(p.streamReveal, true);
  const custom = sanitizePrefs({ codexMode: 'foreground', claudeMode: 'background', autoMinimizeForeground: false });
  assert.equal(custom.codexMode, 'foreground');
  assert.equal(custom.claudeMode, 'background');
  assert.equal(custom.autoMinimizeForeground, false);
});

test('Codex driver settings persist per conversation and route background sends through durable receipts', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kh-wb-driver-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const calls = [];
  const connector = {
    threadBackendId: id => id === 'cc' ? 'claude' : 'codex',
    receiveCodexSend: async (packet, source) => { calls.push({ kind: 'receipt', packet, source }); return { accepted: true }; },
    command: async (packet, source) => {
      calls.push({ kind: 'command', packet, source });
      return packet.action === 'thread.newWithTurn' ? { threadId: 'new-thread' } : { accepted: true };
    },
  };
  const wb = new WorkbenchApi(connector, { configDir: dir });
  const route = (method, url, body) => wb.routeRequest(method, new URL(url, 'http://localhost'), async () => body);
  const thread = '/workbench/threads/main/settings';
  assert.equal((await route('GET', thread + '?driver=1')).effectiveDriverMode, 'background');
  await route('POST', '/workbench/prefs', { codexMode: 'foreground' });
  assert.deepEqual(await route('POST', thread, { driverMode: 'background' }),
    { ok: true, backend: 'codex', driverMode: 'background', effectiveDriverMode: 'background' });
  await assert.rejects(route('POST', '/workbench/threads/cc/settings', { driverMode: 'background' }), /Codex/);
  await assert.rejects(route('POST', thread, { driverMode: 'invalid' }), /无效/);
  await route('POST', '/workbench/prefs', { codexThreadModes: {} }); // stale copy from another client
  assert.equal(calls.length, 0);
  assert.equal((await route('GET', thread)).driverMode, 'background');
  calls.length = 0;
  for (const action of ['turn.start', 'turn.steer', 'followup.enqueue']) {
    const res = await wb.dispatchCommand({ action, threadId: 'main', args: { text: 'hello', requestId: action } });
    assert.equal(res.minimizedForeground, false);
    const { kind, packet, source } = calls.pop();
    assert.deepEqual([kind, source, packet.requestId, packet.args.driverMode], ['receipt', 'desktop-workbench', action, 'background']);
  }
  await route('POST', thread, { effort: 'high' });
  assert.equal(calls.pop().packet.args.driverMode, 'background');
  await route('POST', thread, { effort: 'medium', executionMode: 'foreground' });
  assert.equal(calls.pop().packet.args.driverMode, 'background');
  const staleGroup = await wb.dispatchCommand({ action: 'turn.start', threadId: 'main', args: { text: '继续', driverMode: 'foreground' } });
  assert.equal(calls.pop().kind, 'receipt');
  assert.equal(staleGroup.driverMode, 'background');
  for (const [threadId, args] of [['other', {}], ['cc', {}]]) {
    const res = await wb.dispatchCommand({ action: 'turn.start', threadId, args: { text: 'send', ...args } });
    assert.equal(calls.pop().kind, 'command');
    assert.equal(res.driverMode, 'foreground');
  }
  await wb.dispatchCommand({ action: 'thread.newWithTurn', args: { backend: 'codex', text: 'new', driverMode: 'background' } });
  const restored = new WorkbenchApi(connector, { configDir: dir });
  assert.deepEqual(restored.prefs.codexThreadModes, { main: 'background', 'new-thread': 'background' });
  const cleared = await route('POST', thread, { driverMode: 'auto' });
  assert.equal(cleared.effectiveDriverMode, 'foreground');
  assert.equal(wb.isForegroundMember({ backend: 'codex', threadId: 'main' }), true);
  assert.equal(wb.isForegroundMember({ backend: 'codex', threadId: 'new-thread' }), false);
  assert.equal(wb.isForegroundMember({ backend: 'codex', threadId: 'new-thread', driverMode: 'foreground' }), false);
  await route('POST', '/workbench/prefs', { codexMode: 'background' });
  assert.equal(wb.effectiveDriverMode('codex', 'foreground', 'other'), 'background');
  await route('POST', '/workbench/threads/other/settings', { driverMode: 'foreground' });
  assert.equal(wb.effectiveDriverMode('codex', undefined, 'other'), 'foreground');
});

test('WorkbenchApi reads decrypted local threads/items and dispatches with driver mode + minimize flag', async () => {
  await ready();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kh-wb-'));
  try {
    const key = makeKey();
    const config = { accountKey: key, deviceId: 'pc-1', deviceName: 'DEV-PC', workspace: 'I:\\proj', configFile: path.join(dir, 'config.json') };
    const dh = new DirectHistory(path.join(dir, 'hist'), config);
    await dh.ready;
    const tVal = { id: 't-claude-1', backend: 'claude', title: '重构前端', cwd: 'I:\\proj', updatedAt: 1000, createdAt: 900 };
    await dh.put('/api/v2/history/threads', { id: 't-claude-1', updatedAt: 1000, ...encryptJson(key, 'history.thread', 't-claude-1', 't-claude-1', tVal) });
    const mVal = { type: 'agentMessage', text: '架构方案已完成', createdAt: 1001 };
    await dh.put('/api/v2/history/threads/t-claude-1/items', {
      items: [{ id: 'i1', order: 1, createdAt: 1001, ...encryptJson(key, 'history.item', 't-claude-1', 'i1', mVal) }],
    });

    const dispatched = [];
    const connector = {
      config,
      directHistory: dh,
      threadBackendId: (id) => (id.includes('claude') ? 'claude' : 'codex'),
      handleCommand: async (payload) => { dispatched.push(payload); return { accepted: true, threadId: payload.threadId || 'new-1' }; },
      claude: {},
    };
    const wb = new WorkbenchApi(connector, { configDir: dir });
    const boot = await wb.bootstrap();
    assert.equal(boot.threads.length, 1);
    assert.equal(boot.threads[0].title, '重构前端');
    assert.equal(boot.prefs.codexMode, 'background');
    assert.equal(boot.prefs.claudeMode, 'foreground');

    const loaded = await wb.readLocalItems('t-claude-1');
    assert.equal(loaded.items.length, 1);
    assert.equal(loaded.items[0].text, '架构方案已完成');

    // Sending to Claude defaults to foreground + _workbenchMinimize = true
    const rClaude = await wb.dispatchCommand({ action: 'turn.start', threadId: 't-claude-1', args: { text: '继续' } });
    assert.equal(rClaude.driverMode, 'foreground');
    assert.equal(rClaude.minimizedForeground, true);
    assert.equal(dispatched[0].args._workbenchMinimize, true);

    // Sending to Codex defaults to background + _workbenchMinimize = false
    const rCodex = await wb.dispatchCommand({ action: 'turn.start', threadId: 't-codex-1', args: { text: '写单测' } });
    assert.equal(rCodex.driverMode, 'background');
    assert.equal(rCodex.minimizedForeground, false);
    assert.equal(dispatched[1].args._workbenchMinimize, false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Task Groups support roles, shared brief, @mentions, handoffs, broadcast-compare, and fork-context', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kh-wb-grp-'));
  try {
    const key = makeKey();
    const config = { accountKey: key, deviceId: 'pc-1', deviceName: 'DEV-PC', workspace: 'I:\\proj', configFile: path.join(dir, 'config.json') };
    const dh = new DirectHistory(path.join(dir, 'hist'), config);
    await dh.ready;
    for (const [id, backend, title, reply] of [
      ['t-a', 'claude', '前端重构', '已完成组件拆分'],
      ['t-b', 'codex', '后端接口', '接口单测全过'],
    ]) {
      await dh.put('/api/v2/history/threads', { id, updatedAt: 2000, ...encryptJson(key, 'history.thread', id, id, { id, backend, title, cwd: 'I:\\proj', updatedAt: 2000 }) });
      await dh.put(`/api/v2/history/threads/${id}/items`, {
        items: [{ id: `${id}-m1`, order: 1, createdAt: 2001, ...encryptJson(key, 'history.item', id, `${id}-m1`, { type: 'agentMessage', text: reply, createdAt: 2001 }) }],
      });
    }

    const calls = [];
    let nextNew = 0;
    const connector = {
      config,
      directHistory: dh,
      threadBackendId: (id) => (id === 't-a' ? 'claude' : 'codex'),
      handleCommand: async (payload) => {
        calls.push(payload);
        if (payload.action === 'thread.newWithTurn') return { threadId: `new-${++nextNew}` };
        return { accepted: true };
      },
    };
    const wb = new WorkbenchApi(connector, { configDir: dir });

    const grp = wb.createGroup({
      name: '工作台联调群',
      goal: '打通 Phase 1',
      brief: '统一采用暖纸色设计语言',
      members: [
        { threadId: 't-a', backend: 'claude', role: '架构师' },
        { threadId: 't-b', backend: 'codex', role: '实现工程师' },
      ],
    });
    assert.equal(grp.members.length, 2);

    await assert.rejects(wb.sendToGroup(grp.id, {
      text: '核对目标再派发', targetThreadIds: ['t-b', 'removed-thread'],
    }), /本次未派发/);
    assert.equal(calls.length, 0);
    // Unified timeline merges both members
    const timeline = await wb.groupTimeline(grp.id);
    assert.equal(timeline.members.length, 2);
    assert.ok(timeline.entries.some((e) => e.text === '已完成组件拆分' && e.role === '架构师'));
    assert.ok(timeline.entries.some((e) => e.text === '接口单测全过' && e.role === '实现工程师'));

    // Handoff from Claude Architect to Codex Implementer with shared brief
    const sent = await wb.sendToGroup(grp.id, {
      targetThreadIds: ['t-b', 't-b'],
      text: '按这个结构补齐后端接口',
      includeBrief: true,
      handoffFrom: { role: '架构师', backend: 'claude', title: '前端重构', text: '已完成组件拆分' },
    });
    assert.equal(sent.ok, true);
    assert.equal(sent.results.length, 1);
    const receipt = sent.results[0];
    assert.equal(receipt.requestId, calls[0].requestId);
    assert.equal(receipt.requestId, calls[0].args.requestId);
    assert.equal(receipt.textHash, crypto.createHash('sha256').update(calls[0].args.text).digest('hex'));
    const userEcho = { type: 'userMessage', requestId: receipt.requestId, text: calls[0].args.text, createdAt: 2002 };
    await dh.put('/api/v2/history/threads/t-b/items', {
      items: [{ id: 'ack', order: 2, createdAt: 2002, ...encryptJson(key, 'history.item', 't-b', 'ack', userEcho) }],
    });
    const entry = (await wb.groupTimeline(grp.id)).entries.find(e => e.id === 't-b:ack');
    assert.equal(entry.requestId, receipt.requestId);
    assert.equal(entry.textHash, receipt.textHash);
    assert.match(calls[0].args.text, /架构师（Claude Code）/);
    assert.match(calls[0].args.text, /统一采用暖纸色设计语言/);
    assert.match(calls[0].args.text, /已完成组件拆分/);

    // Broadcast Compare spawns 2 threads & binds compare group
    const cmp = await wb.broadcastCompare({
      prompt: '设计一个缓存淘汰策略',
      cwd: 'I:\\proj',
      targets: [{ backend: 'codex' }, { backend: 'claude' }],
    });
    assert.equal(cmp.group.kind, 'compare');
    assert.equal(cmp.group.members.length, 2);

    // Fork Context packages source turns into target backend
    const forked = await wb.forkContext({
      sourceThreadId: 't-a',
      targetBackend: 'codex',
      instruction: '请接着实现单测',
    });
    assert.ok(forked.newThreadId);
    assert.match(forked.promptPreview, /跨智能体上下文接力/);

    // Helpers sanity check
    assert.match(buildHandoffPrompt({ fromRole: '审稿人', fromBackend: 'dsh', text: '发现2处风险' }), /DeepSeek/);
    assert.match(buildForkContextPrompt({ sourceBackend: 'claude', turns: [{ role: 'user', text: 'hi' }] }), /Claude Code/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('relay rule creates a human-in-the-loop suggestion and NEVER auto-sends without confirmation', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kh-wb-rly-'));
  try {
    const key = makeKey();
    const config = { accountKey: key, deviceId: 'pc-1', deviceName: 'DEV-PC', workspace: 'I:\\proj', configFile: path.join(dir, 'config.json') };
    const dh = new DirectHistory(path.join(dir, 'hist'), config);
    await dh.ready;
    await dh.put('/api/v2/history/threads', { id: 't-a', updatedAt: 2000, ...encryptJson(key, 'history.thread', 't-a', 't-a', { id: 't-a', backend: 'claude', title: '架构', updatedAt: 2000 }) });
    await dh.put('/api/v2/history/threads/t-a/items', {
      items: [{ id: 'm1', order: 1, createdAt: 2001, ...encryptJson(key, 'history.item', 't-a', 'm1', { type: 'agentMessage', text: '接口契约已定稿', createdAt: 2001 }) }],
    });

    const dispatched = [];
    const wb = new WorkbenchApi({
      config,
      directHistory: dh,
      threadBackendId: (id) => (id === 't-a' ? 'claude' : 'codex'),
      handleCommand: async (p) => { dispatched.push(p); return { accepted: true }; },
    }, { configDir: dir });

    const grp = wb.createGroup({
      name: '合规接力测试',
      members: [
        { threadId: 't-a', backend: 'claude', role: '架构师' },
        { threadId: 't-b', backend: 'codex', role: '实现工程师' },
      ],
    });
    wb.updateGroup(grp.id, { relays: [{ fromThreadId: 't-a', toThreadId: 't-b', promptTemplate: '按契约实现', enabled: true }] });

    // Trigger running -> completed transition
    wb.onConnectorEmit('thread.status', 't-a', { status: 'running', backend: 'claude' });
    wb.onConnectorEmit('thread.status', 't-a', { status: 'idle', backend: 'claude' });
    await new Promise((r) => setTimeout(r, 1100));

    // Must NOT have auto-dispatched anything unattended!
    assert.equal(dispatched.length, 0);
    assert.equal(grp.pendingRelays.length, 1);
    assert.equal(grp.pendingRelays[0].sourceText, '接口契约已定稿');

    // Only after explicit human confirmation does it dispatch
    const res = await wb.resolveRelaySuggestion(grp.id, grp.pendingRelays[0].id, { approve: true });
    assert.equal(res.ok, true);
    assert.equal(dispatched.length, 1);
    assert.equal(grp.pendingRelays.length, 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('onStreamDelta buffers local deltas and clears cleanly on stream completion', async () => {
  const wb = new WorkbenchApi({ config: {} });
  wb.onStreamDelta('t1', { channel: 'text', delta: '你好', itemId: 'm1' });
  wb.onStreamDelta('t1', { channel: 'text', delta: '世界', itemId: 'm1' });
  assert.equal(wb.streams.get('t1').text, '你好世界');
  wb.clearStream('t1');
  assert.equal(wb.streams.has('t1'), false);
});

test('a cancelled member clears streaming text and keeps the live status before the index is written', async () => {
  const wb = new WorkbenchApi({ config: {} });
  const group = wb.createGroup({ name: '取消', members: [{ threadId: 'new-codex', backend: 'codex' }] });
  wb.readLocalThreads = async () => [];
  wb.readLocalItems = async () => ({ items: [] });
  let relays = 0;
  wb.maybeTriggerAutoRelay = async () => { relays++; };
  wb.onConnectorEmit('thread.status', 'new-codex', { status: 'running' });
  const active = await wb.groupTimeline(group.id);
  assert.equal(active.members[0].status, 'running');
  wb.onStreamDelta('new-codex', { channel: 'text', delta: '半句', itemId: 'm1' });
  wb.onConnectorEmit('thread.status', 'new-codex', { status: 'cancelled' });
  assert.equal(wb.streams.has('new-codex'), false);
  assert.equal((await wb.groupTimeline(group.id)).members[0].status, 'cancelled');
  assert.equal(relays, 0);
});

test('a member stopped on an approval or a question gets no relay card; desktop_waiting is not done', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kh-wb-wait-'));
  try {
    const key = makeKey();
    const config = { accountKey: key, deviceId: 'pc-1', workspace: 'I:\\proj', configFile: path.join(dir, 'config.json') };
    const dh = new DirectHistory(path.join(dir, 'hist'), config);
    await dh.ready;
    await dh.put('/api/v2/history/threads', { id: 't-a', updatedAt: 2000, ...encryptJson(key, 'history.thread', 't-a', 't-a', { id: 't-a', backend: 'claude', title: '架构', updatedAt: 2000 }) });
    await dh.put('/api/v2/history/threads/t-a/items', {
      items: [{ id: 'm1', order: 1, createdAt: 2001, ...encryptJson(key, 'history.item', 't-a', 'm1', { type: 'agentMessage', text: '先要你批准', createdAt: 2001 }) }],
    });
    const wb = new WorkbenchApi({ config, directHistory: dh, threadBackendId: (id) => (id === 't-a' ? 'claude' : 'codex'), handleCommand: async () => ({}) }, { configDir: dir });
    const grp = wb.createGroup({ name: 'g', members: [{ threadId: 't-a', role: '架构师' }, { threadId: 't-b', role: '实现' }] });
    wb.updateGroup(grp.id, { relays: [{ fromThreadId: 't-a', toThreadId: 't-b', enabled: true, autoSend: true, maxHops: 3 }] });
    assert.equal(grp.relays[0].autoSend, undefined, 'auto-send is no longer kept');

    wb.onConnectorEmit('thread.status', 't-a', { status: 'running' });
    wb.onConnectorEmit('thread.status', 't-a', { status: 'desktop_waiting' });
    await new Promise((r) => setTimeout(r, 1100));
    assert.equal((grp.pendingRelays || []).length, 0);

    wb.onConnectorEmit('thread.status', 't-a', { status: 'running' });
    wb.onConnectorEmit('approval.request', 't-a', { rpcId: 'ap-1', method: 'exec' });
    wb.onConnectorEmit('thread.status', 't-a', { status: 'idle' });
    await new Promise((r) => setTimeout(r, 1100));
    assert.equal((grp.pendingRelays || []).length, 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('groups file keeps no message bodies; member edits keep role note, color and driver mode', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kh-wb-priv-'));
  try {
    const sent = [];
    const wb = new WorkbenchApi({ config: { workspace: 'I:\\proj' }, threadBackendId: (id) => (id === 't-a' ? 'claude' : 'codex'), handleCommand: async (p) => { sent.push(p); return {}; } }, { configDir: dir });
    const grp = wb.createGroup({ name: 'g', members: [{ threadId: 't-a', role: '架构师', roleNote: '只做设计', color: '#123456' }, { threadId: 't-b', role: '实现' }] });
    wb.updateMember(grp.id, 't-a', { driverMode: 'background' });
    const picture = await wb.saveAttachment({ name: 'a.png', dataUrl: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9WGYo9AAAAAASUVORK5CYII=' });
    await wb.sendToGroup(grp.id, { text: '机密的需求正文', attachments: [picture] });
    grp.pendingRelays = [{ id: 's1', sourceText: '某位成员的回复原文', fromThreadId: 't-a', toThreadId: 't-b' }];
    wb.saveGroups();
    const onDisk = fs.readFileSync(path.join(dir, 'workbench-groups.json'), 'utf8');
    assert.doesNotMatch(onDisk, /机密的需求正文/);
    assert.doesNotMatch(onDisk, /某位成员的回复原文/);
    assert.match(onDisk, /7 字 · 1 个附件/);
    assert.equal(sent[0].args.text, '机密的需求正文');
    assert.equal(sent[0].args.attachments[0].path, picture.path);
    assert.equal(sent[0].args.attachments[0].mimeType, 'image/png');
    const old = wb.desktopHistoryMessage({ type: 'userMessage', text: `看图\n\n[附件「a.png」已保存在：${picture.path}]` });
    assert.equal(old.text, '看图');
    assert.equal(wb.readImage(old.imageRefs[0]).dataUrl, 'data:image/png;base64,' + fs.readFileSync(picture.path).toString('base64'));
    assert.throws(() => wb.workbenchAttachments([{ path: path.join(dir, 'unrelated.png') }]), /重新添加/);

    // The editor sends only threadId/backend/role/roleNote: color and driver mode are kept.
    wb.updateGroup(grp.id, { members: [{ threadId: 't-a', backend: 'claude', role: '总架构师' }, { threadId: 't-b', backend: 'codex', role: '实现' }] });
    const a = grp.members.find((m) => m.threadId === 't-a');
    assert.equal(a.role, '总架构师');
    assert.equal(a.roleNote, '只做设计');
    assert.equal(a.color, '#123456');
    assert.equal(a.driverMode, 'background');

    // An old file with bodies in the log is cleaned when loaded.
    fs.writeFileSync(path.join(dir, 'workbench-groups.json'), JSON.stringify({ groups: [{ id: 'old', members: [], log: [{ kind: 'mention', text: '发送给 @x(codex)：旧的正文' }], pendingRelays: [{ sourceText: '旧回复' }] }] }));
    const again = new WorkbenchApi({ config: {} }, { configDir: dir });
    assert.equal(again.groups[0].log[0].text, '发送给 @x(codex)');
    assert.equal(again.groups[0].pendingRelays, undefined);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('group sends reach background members in parallel and foreground ones one at a time', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kh-wb-par-'));
  try {
    let running = 0; let maxBackground = 0; let fgRunning = 0; let foregroundOverlap = false;
    const backends = { 'c-1': 'codex', 'c-2': 'codex', 'cl-1': 'claude', 'cl-2': 'claude' };
    const wb = new WorkbenchApi({
      config: {},
      threadBackendId: (id) => backends[id],
      handleCommand: async (p) => {
        const fg = p.args.driverMode === 'foreground';
        if (fg) { fgRunning++; if (fgRunning > 1) foregroundOverlap = true; } else { running++; maxBackground = Math.max(maxBackground, running); }
        await new Promise((r) => setTimeout(r, 40));
        if (fg) fgRunning--; else running--;
        return {};
      },
    }, { configDir: dir });
    const grp = wb.createGroup({ name: 'g', members: Object.keys(backends).map((threadId) => ({ threadId, role: threadId })) });
    const res = await wb.sendToGroup(grp.id, { text: '大家开工' });
    assert.equal(res.results.length, 4);
    assert.equal(maxBackground, 2, 'both Codex members at once');
    assert.equal(foregroundOverlap, false, 'Claude desktop members one after another');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('compare takes up to 4 targets with their own model and effort, and reports a failed one', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kh-wb-cmp-'));
  try {
    const calls = [];
    let n = 0;
    const wb = new WorkbenchApi({
      config: { workspace: 'I:\\proj' },
      threadBackendId: () => 'codex',
      handleCommand: async (p) => {
        calls.push(p);
        if (p.args.backend === 'dsh') throw new Error('DSH 没开');
        n += 1;
        return { threadId: `n-${n}` };
      },
    }, { configDir: dir });
    const res = await wb.broadcastCompare({
      prompt: '比较两种方案',
      targets: [
        { backend: 'codex', model: 'gpt-5.5', effort: 'high' },
        { backend: 'codex', model: 'gpt-5.5', effort: 'low' },
        { backend: 'pi' },
        { backend: 'dsh' },
        { backend: 'hermes' },
      ],
    });
    assert.equal(calls.length, 4, 'a fifth target is ignored');
    const byEffort = (e) => calls.find((p) => p.args.effort === e);
    assert.equal(byEffort('high').args.model, 'gpt-5.5');
    assert.ok(byEffort('low'));
    assert.equal(res.group.members.length, 3);
    assert.equal(res.failures.length, 1);
    assert.match(res.failures[0].error, /DSH 没开/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Codex foreground fallback only resends a confirmed pre-send failure and avoids shared titles', async () => {
  let fallback = 0;
  let attempts = 0;
  let delivery = 'uncertain';
  const connector = {
    config: {}, codexTitleShared: () => false,
    codexDesktopSteer: { steer: async () => { attempts++; return { delivery }; } },
    handleCommand: async () => { fallback++; return { accepted: true }; },
  };
  const wb = new WorkbenchApi(connector);
  const command = { action: 'turn.start', threadId: 'source', args: { title: '同名任务', text: '继续', driverMode: 'foreground' } };
  wb.prefs.codexMode = 'foreground';
  await assert.rejects(wb.dispatchCommand(command), /未确认送达/);
  assert.equal(fallback, 0);
  delivery = 'confirmed';
  await wb.dispatchCommand(command);
  assert.equal(fallback, 0);
  delivery = 'not_sent';
  await wb.dispatchCommand(command);
  assert.equal(fallback, 1);
  connector.codexTitleShared = () => true;
  await wb.dispatchCommand(command);
  assert.equal(attempts, 3);
  assert.equal(fallback, 2);
});

test('workbench preserves definitive durable delivery errors and leaves uncertain errors unclassified', async () => {
  let result = { failed: true, accepted: false, queued: false, item: { delivery: 'not_sent', code: 'CLAUDE_CLI_SIGNED_OUT', reason: '未登录' } };
  const wb = new WorkbenchApi({ config: {}, command: async () => result });
  const cmd = { action: 'turn.start', threadId: 'chat', args: { backend: 'claude', text: '测试' } };
  await assert.rejects(wb.dispatchCommand(cmd), { delivery: 'not_sent', code: 'CLAUDE_CLI_SIGNED_OUT' });
  result = { uncertain: true, accepted: false, item: { reason: '请核对' } };
  await assert.rejects(wb.dispatchCommand(cmd), e => e.message === '请核对' && !e.delivery);
});

test('desktop compare keeps unconfirmed deliveries out of the group and preserves each reason', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kh-wb-receipt-'));
  try {
    const wb = new WorkbenchApi({
      config: {},
      handleCommand: async ({threadId}) => ({
        pending: { accepted: false, queued: true },
        failed: { accepted: false, reason: '余额不足' },
        unknown: { delivery: 'uncertain', reason: '超时，请核对会话' },
      })[threadId] || {},
    }, { configDir: dir });
    const targets = ['pending', 'failed', 'unknown'].map(threadId => ({ threadId, backend: 'hermes' }));
    const result = await wb.broadcastCompare({ prompt: '核对', targets });
    assert.deepEqual(result.members.map(m => m.threadId), ['pending']);
    assert.deepEqual(result.failures.map(f => f.error), ['余额不足', '超时，请核对会话']);
    assert.match(result.group.log.at(-1).text, /余额不足.*超时，请核对会话/);
    await assert.rejects(wb.broadcastCompare({ prompt: '核对', targets: targets.slice(1) }), /均未确认送达/);
    wb.readLocalThreads = async () => [];
    wb.readLocalItems = async () => ({ items: [] });
    await assert.rejects(wb.forkContext({ sourceThreadId: 'source', targetBackend: 'hermes' }), /没有返回新会话/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('member settings list each model with its own efforts and write through settings.set', async () => {
  const calls = [];
  const wb = new WorkbenchApi({
    config: {},
    threadBackendId: (id) => (id === 'cl' ? 'claude' : id === 'ds' ? 'dsh' : id === 'hm' ? 'hermes' : 'codex'),
    codex: { request: async () => ({ data: [
      { model: 'gpt-5.5', displayName: 'GPT-5.5', supportedReasoningEfforts: [{ reasoningEffort: 'low' }, { reasoningEffort: 'xhigh' }], defaultReasoningEffort: 'low' },
      { model: 'mini', displayName: 'Mini', supportedReasoningEfforts: [] },
    ] }) },
    claudeSettingsResult: () => ({ model: 'opus', effort: 'max', permissionMode: 'default' }),
    publishClaudeModelCatalog: () => [{ value: 'opus', label: 'Opus', efforts: ['high', 'max'] }],
    handleCommand: async (p) => {
      calls.push(p);
      if (p.action === 'thread.settings.read' && p.args.backend === 'codex') return { model: 'gpt-5.5', effort: 'xhigh', permissionMode: 'auto' };
      if (p.action === 'thread.settings.read' && p.args.backend === 'dsh') {
        return {
          settings: { model: 'deepseek/v4', effort: '', permissionMode: 'ask' },
          catalog: { groups: [{ id: 'deepseek', name: 'DeepSeek', models: [{ id: 'v4', name: 'V4', reasoning: { efforts: [{ id: 'high', name: '高' }] } }] }] },
          permissionCatalog: { options: [{ value: 'ask', name: '询问' }] },
        };
      }
      if (p.action === 'thread.settings.read' && p.args.backend === 'hermes') {
        return { settings: { model: 'custom/custom:sonnet' }, catalog: { groups: [{ id: 'custom', name: 'Custom', models: [{ id: 'custom:sonnet', name: 'Sonnet' }] }] } };
      }
      return { reason: '下一轮生效' };
    },
  });
  const codex = await wb.readMemberSettings('cx');
  assert.equal(codex.current.effort, 'xhigh');
  assert.deepEqual(codex.models[0].efforts.map((e) => e.id), ['low', 'xhigh']);
  assert.equal(codex.models[1].efforts.length, 0);
  assert.equal(codex.permissionModes.length, 3);
  const claude = await wb.readMemberSettings('cl');
  assert.equal(claude.current.model, 'opus');
  assert.deepEqual(claude.models.find((m) => m.id === 'opus').efforts.map((e) => e.id), ['high', 'max']);
  const dsh = await wb.readMemberSettings('ds');
  assert.equal(dsh.models[0].id, 'deepseek/v4');
  assert.equal(dsh.permissionModes[0].label, '询问');
  const saved = await wb.applyMemberSettings('cx', { model: 'gpt-5.5', effort: 'low' });
  assert.equal(saved.reason, '下一轮生效');
  const set = calls.find((p) => p.action === 'settings.set');
  assert.deepEqual(set.args.settings, { model: 'gpt-5.5', effort: 'low' });
  const hermes = await wb.readMemberSettings('hm');
  assert.equal(hermes.current.model, 'custom/custom:sonnet');
  assert.equal(hermes.models[0].id, 'custom/custom:sonnet');
  assert.deepEqual(hermes.models[0].efforts, []);
  assert.deepEqual(hermes.permissionModes, []);
  await wb.applyMemberSettings('hm', { model: 'custom/custom:sonnet' });
  const hermesSet = calls.find((p) => p.action === 'settings.set' && p.args.backend === 'hermes');
  assert.deepEqual(hermesSet.args.settings, { model: 'custom/custom:sonnet' });
  await assert.rejects(() => wb.applyMemberSettings('hm', { model: 'x', effort: 'high' }), /Hermes/);
  await assert.rejects(() => wb.applyMemberSettings('hm', { model: 'x', permissionMode: 'auto' }), /Hermes/);
});

test('handoff carries earlier turns, the source folder and the files changed in its last turn', () => {
  const text = buildHandoffPrompt({
    fromRole: '实现', fromBackend: 'codex', text: '改完了', instruction: '请审查',
    earlier: [{ role: 'user', text: '先改登录' }, { role: 'assistant', text: '登录已改' }],
    fromCwd: 'I:\\a', targetCwd: 'I:\\b', files: ['src/login.js'],
  });
  assert.match(text, /此前几轮要点/);
  assert.match(text, /先改登录/);
  assert.ok(text.includes('和你的目录 I:\\b 不同'));
  assert.ok(text.includes('src/login.js'));
});

test('parseDispatch reads 【派给 @角色】 blocks and matches members', () => {
  const { parseDispatch } = require('../src/workbench-api');
  const members = [{ threadId: 'a', role: '实现工程师', backend: 'codex' }, { threadId: 'b', role: '审稿人', backend: 'claude' }];
  const items = parseDispatch('先这样分工：\n【派给 @实现工程师】\n写登录接口\n【派给：审稿人（Claude）】\n审查接口设计\n【派给 @设计师】\n画图', members);
  assert.equal(items.length, 3);
  assert.equal(items[0].toThreadId, 'a');
  assert.equal(items[0].text, '写登录接口');
  assert.equal(items[1].toThreadId, 'b');
  assert.equal(items[2].toThreadId, null);
  assert.equal(parseDispatch('没有派活，直接给结论', members).length, 0);
});

async function modeFixture(prefix) {
  await ready();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  const key = makeKey();
  const config = { accountKey: key, deviceId: 'pc-1', workspace: 'I:\\proj', configFile: path.join(dir, 'config.json') };
  const dh = new DirectHistory(path.join(dir, 'hist'), config);
  await dh.ready;
  const backends = { 't-s': 'claude', 't-a': 'codex', 't-b': 'codex' };
  for (const id of Object.keys(backends)) {
    await dh.put('/api/v2/history/threads', { id, updatedAt: 1, ...encryptJson(key, 'history.thread', id, id, { id, backend: backends[id], title: id, cwd: 'I:\\proj', updatedAt: 1 }) });
  }
  let order = 10;
  const message = async (id, text, type, requestId) => {
    order += 1;
    await dh.put(`/api/v2/history/threads/${id}/items`, {
      items: [{ id: `${id}-${order}`, order, createdAt: order, ...encryptJson(key, 'history.item', id, `${id}-${order}`, { type, text, createdAt: order, requestId }) }],
    });
  };
  const reply = (id, text) => message(id, text, 'agentMessage');
  const echo = (command) => message(command.threadId, command.args.text, 'userMessage', command.requestId);
  const sent = [];
  const wb = new WorkbenchApi({
    config, directHistory: dh,
    threadBackendId: (id) => backends[id] || 'codex',
    handleCommand: async (p) => { sent.push(p); return {}; },
  }, { configDir: dir });
  wb.prefs.claudeMode = 'background';
  const finish = async (id) => {
    wb.onConnectorEmit('thread.status', id, { status: 'running' });
    wb.onConnectorEmit('thread.status', id, { status: 'idle' });
    await new Promise((r) => setTimeout(r, 1000));
  };
  return { dir, wb, sent, reply, echo, finish };
}

test('supervisor mode: the request goes to the supervisor, its dispatch and the members\' report wait for the user', async () => {
  const { dir, wb, sent, reply, echo, finish } = await modeFixture('kh-wb-sup-');
  try {
    const grp = wb.createGroup({ name: '登录功能', mode: 'supervisor', supervisorId: 't-s', members: [{ threadId: 't-s', role: '架构师' }, { threadId: 't-a', role: '实现工程师' }, { threadId: 't-b', role: '审稿人' }] });
    assert.equal(grp.supervisorId, 't-s');

    await wb.sendToGroup(grp.id, { text: '做一个登录页' });
    assert.equal(sent.length, 1);
    assert.equal(sent[0].threadId, 't-s');
    assert.match(sent[0].args.text, /@实现工程师（Codex）/);
    assert.match(sent[0].args.text, /【派给 @成员名称】/);
    assert.match(sent[0].args.text, /做一个登录页/);

    await reply('t-s', '分两步：\n【派给 @实现工程师】\n写页面和接口\n【派给 @审稿人】\n审查安全');
    await finish('t-s');
    const plan = grp.pendingRelays.find((c) => c.type === 'dispatch');
    assert.ok(plan, 'a dispatch card');
    assert.equal(plan.items.length, 2);
    await assert.rejects(wb.resolveRelaySuggestion(grp.id, plan.id, {approve:true, items:[]}), /至少选择/);
    assert.ok(grp.pendingRelays.some(c => c.id === plan.id));
    wb.updateGroup(grp.id, { brief: '联调要求已更新' });
    assert.ok(grp.pendingRelays.some(card => card.id === plan.id), 'saving the brief must preserve supervisor dispatch');
    assert.equal(sent.length, 1, 'nothing sent before the user confirms');

    await wb.resolveRelaySuggestion(grp.id, plan.id, { approve: true });
    const toA = sent.find((p) => p.threadId === 't-a');
    assert.match(toA.args.text, /来自主管 架构师/);
    assert.match(toA.args.text, /写页面和接口/);
    const toB = sent.find(p => p.threadId === 't-b');
    assert.ok(toB);
    await echo(toA);
    await echo(toB);

    await reply('t-a', '页面和接口写好了');
    await finish('t-a');
    assert.equal(grp.pendingRelays.filter((c) => c.type === 'report').length, 0, 'waits for every member');
    await reply('t-b', '发现一处 XSS');
    await finish('t-b');
    const report = grp.pendingRelays.find((c) => c.type === 'report');
    assert.ok(report);
    assert.equal(report.items.length, 2);
    wb.updateGroup(grp.id, { name: '联调群' });
    assert.ok(grp.pendingRelays.some(card => card.id === report.id), 'renaming the group must preserve a pending report');

    const before = sent.length;
    await wb.resolveRelaySuggestion(grp.id, report.id, { approve: true, instruction: '优先修 XSS' });
    const toSup = sent[before];
    assert.equal(toSup.threadId, 't-s');
    assert.match(toSup.args.text, /页面和接口写好了/);
    assert.match(toSup.args.text, /发现一处 XSS/);
    assert.match(toSup.args.text, /优先修 XSS/);

    await reply('t-s', '结论：可以上线');
    await finish('t-s');
    assert.match(grp.log.at(-1).text, /给出了结论/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('existing pipeline groups keep their order and pending cards when a mode change is rejected', async () => {
  const { dir, wb, sent, reply, finish } = await modeFixture('kh-wb-pipe-');
  try {
    const grp = wb.createGroup({ name: '流水线', mode: 'pipeline', members: [{ threadId: 't-a', role: '实现' }, { threadId: 't-b', role: '测试' }] });
    wb.updateGroup(grp.id, { mode: 'pipeline', pipelineOrder: ['t-b', 't-a'] });
    await wb.sendToGroup(grp.id, { text: '先写测试再实现' });
    assert.deepEqual(sent.map((p) => p.threadId), ['t-b']);
    await reply('t-b', '测试写好了');
    await finish('t-b');
    const card = grp.pendingRelays.find((c) => c.type === 'pipeline');
    assert.equal(card.toThreadId, 't-a');
    assert.match(card.instruction, /第 2 棒/);
    await wb.resolveRelaySuggestion(grp.id, card.id, { approve: true });
    assert.equal(sent.at(-1).threadId, 't-a');
    assert.match(sent.at(-1).args.text, /测试写好了/);
    await reply('t-a', '实现完成');
    await finish('t-a');
    assert.match(grp.log.at(-1).text, /最后一棒/);

    await reply('t-b', '又写了一些');
    await finish('t-b');
    assert.equal(grp.pendingRelays.filter((c) => c.type === 'pipeline').length, 1);
    assert.throws(() => wb.updateGroup(grp.id, { mode: 'parallel', name:'改名' }), /已固定/);
    assert.equal(grp.name,'流水线');
    assert.equal(grp.mode,'pipeline');
    assert.equal(grp.pendingRelays.filter(c => c.type === 'pipeline').length, 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('turnOps reads the last turn\'s commands, results, changed files and errors', () => {
  const { turnOps, opsSection } = require('../src/workbench-api');
  const ops = turnOps([
    { type: 'commandExecution', text: 'old command', status: 'completed' },
    { type: 'userMessage', text: '修一下登录' },
    { type: 'commandExecution', text: 'npm test\n\n# pass 12\n# fail 0', status: 'completed' },
    { type: 'commandExecution', text: 'node build.js\n\nError: missing file\nat line 3', status: 'failed', exitCode: 1 },
    { type: 'fileChange', text: '修改 src/login.js\n新建 src/auth.js' },
    { type: 'turnError', text: '网络超时\n详细' },
    { type: 'agentMessage', text: '改好了' },
  ]);
  assert.equal(ops.commandCount, 2);
  assert.equal(ops.failedCount, 1);
  assert.deepEqual(ops.commands[0].tail, ['# pass 12', '# fail 0']);
  assert.equal(ops.commands[1].exit, 1);
  assert.deepEqual(ops.files, ['src/login.js', 'src/auth.js']);
  assert.deepEqual(ops.errors, ['网络超时']);
  const text = opsSection(ops, { sameCwd: true });
  assert.match(text, /成功：npm test → # pass 12 \/ # fail 0/);
  assert.match(text, /失败（退出码 1）：node build\.js/);
  assert.match(text, /git diff/);
});

test('handoff asks the source for a summary first, then offers a summary card', async () => {
  const { dir, wb, sent, reply, echo, finish } = await modeFixture('kh-wb-sum-');
  try {
    const grp = wb.createGroup({ name: '交接', members: [{ threadId: 't-a', role: '实现' }, { threadId: 't-b', role: '审稿' }] });
    await wb.requestHandoffSummary(grp.id, { fromThreadId: 't-a', toThreadId: 't-b', instruction: '审查安全' });
    assert.equal(sent.at(-1).threadId, 't-a');
    assert.match(sent.at(-1).args.text, /交接摘要/);
    assert.match(sent.at(-1).args.text, /否掉的方案/);
    assert.match(sent.at(-1).args.text, /审查安全/);

    await echo(sent.at(-1));
    await reply('t-a', '结论：登录改好了\n关键决定：用 JWT');
    await finish('t-a');
    const card = grp.pendingRelays.find((c) => c.type === 'summary');
    assert.ok(card);
    assert.equal(card.toThreadId, 't-b');
    await wb.resolveRelaySuggestion(grp.id, card.id, { approve: true });
    const toB = sent.at(-1);
    assert.equal(toB.threadId, 't-b');
    assert.match(toB.args.text, /对方写的交接摘要/);
    assert.match(toB.args.text, /用 JWT/);
    assert.match(toB.args.text, /审查安全/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('附带群上下文 gives each target the other members\' latest replies, not its own', async () => {
  const { dir, wb, sent, reply } = await modeFixture('kh-wb-ctx-');
  try {
    const grp = wb.createGroup({ name: '上下文', members: [{ threadId: 't-a', role: '实现' }, { threadId: 't-b', role: '审稿' }] });
    await reply('t-a', '接口写好了，在 api.js');
    await reply('t-b', '我看过设计，没问题');
    await wb.sendToGroup(grp.id, { targetThreadIds: ['t-b'], text: '请审查接口', includeContext: true });
    const toB = sent.at(-1);
    assert.match(toB.args.text, /群里其他成员的最新进展/);
    assert.match(toB.args.text, /@实现（Codex）：接口写好了/);
    assert.doesNotMatch(toB.args.text, /我看过设计/);
    assert.match(toB.args.text, /【本次指令】\n请审查接口/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('readImage serves both SHA-256 historyImages and chunked Claude transcript images', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kh-wb-img-'));
  try {
    const sampleBytes = Buffer.from('PNG_FAKE_BYTES_0123456789');
    const sha = 'a'.repeat(64);
    const imgFile = path.join(dir, `${sha}.png`);
    fs.writeFileSync(imgFile, sampleBytes);

    const wb = new WorkbenchApi({
      config: {},
      historyImages: {
        find: (ref) => (ref === sha ? { file: imgFile, mimeType: 'image/png' } : null),
      },
      claudeTranscriptImage: ({ threadId, ref, offset = 0 }) => {
        if (threadId !== 'cl-1' || ref !== 'uuid-1/0/0') throw new Error('missing');
        const full = Buffer.from('CLAUDE_CHUNKED_IMAGE_DATA');
        const slice = full.subarray(offset, offset + 10);
        return { mimeType: 'image/jpeg', total: full.length, offset, eof: offset + slice.length >= full.length, data: slice.toString('base64') };
      },
      openClaudeOnDesktop: async (tid) => ({ opened: true, tid }),
    }, { configDir: dir });

    const fromHistory = wb.readImage({ ref: sha });
    assert.equal(fromHistory.mimeType, 'image/png');
    assert.equal(fromHistory.bytes, sampleBytes.length);
    assert.equal(fromHistory.dataUrl, `data:image/png;base64,${sampleBytes.toString('base64')}`);

    const fromClaude = wb.readImage({ threadId: 'cl-1', ref: 'uuid-1/0/0' });
    assert.equal(fromClaude.mimeType, 'image/jpeg');
    assert.equal(fromClaude.dataUrl, `data:image/jpeg;base64,${Buffer.from('CLAUDE_CHUNKED_IMAGE_DATA').toString('base64')}`);

    const opened = await wb.dispatchCommand({ action: 'desktop.open', threadId: 'cl-1', args: { backend: 'claude' } });
    assert.equal(opened.ok, true);
    assert.equal(opened.result.tid, 'cl-1');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('workbench async questions follow the real tracker snapshot and the published boolean pending flag', () => {
  const { CodexQuestionTracker } = require('../src/codex-questions');
  const tracker = new CodexQuestionTracker();
  const wb = new WorkbenchApi({codexQuestionTracker:tracker,config:{}});
  const row = {id:'["request_user_input_async","ask",0]',question:'选择地点',options:['甲','乙']};
  tracker.apply('t', {type:'start',at:1,turnId:'turn'});
  tracker.apply('t', {type:'ask',at:2,callId:'ask',questions:[row]});
  assert.deepEqual(wb.waitingForThread('t').questions,[row]);
  assert.equal(wb.waitingForThread('t').async,true);
  wb.onConnectorEmit('codex.question.state','t',tracker.snapshot('t'));
  tracker.apply('t',{type:'answer',at:3,ids:[row.id]});
  wb.onConnectorEmit('codex.question.state','t',tracker.snapshot('t'));
  assert.equal(wb.waitingForThread('t'),null);
  wb.onConnectorEmit('codex.question','other',{pending:true,questions:[row]});
  assert.equal(wb.waitingForThread('other').backend,'codex');
  wb.onConnectorEmit('codex.question.state','other',{pending:false,questions:[]});
  assert.equal(wb.waitingForThread('other'),null);
});

test('skipping an owned background question dismisses just its local card across a restart', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(),'kh-wb-skip-'));
  const row = (call, index) => ({ id: JSON.stringify(['request_user_input_async',call,index]), question: call + index });
  const first = [row('a',0),row('a',1)];
  const second = row('b',0);
  const snapshot = { pending:true, questions:[...first,second] };
  let forwarded = 0;
  const connector = { config:{}, isBridgeOwnedThread:id=>id==='owned', codexQuestionTracker:{ snapshot:()=>snapshot },
    command:async()=>{forwarded++;} };
  try {
    const wb = new WorkbenchApi(connector, {configDir:dir});
    const rows = first.map(r=>({...r,skip:true}));
    const send = (id,group) => wb.dispatchCommand({action:'workbench.question.dismiss',threadId:id,args:{rows:group}});
    await assert.rejects(send('other',rows));
    await assert.rejects(send('owned',rows.slice(1)));
    await assert.rejects(send('owned',[{...rows[0],question:'旧题'},rows[1]]));
    assert.equal(wb.waitingForThread('owned').skipScope,'workbench');
    assert.deepEqual((await send('owned',rows)).result.skipped,first.map(r=>r.id));
    assert.deepEqual((await send('owned',rows)).result.skipped,first.map(r=>r.id));
    const restored = new WorkbenchApi(connector,{configDir:dir});
    assert.deepEqual(restored.waitingForThread('owned').questions,[second]);
    assert.equal(restored.waitingForThread('other').questions.length,3);
    assert.equal(forwarded,0);
  } finally { fs.rmSync(dir,{recursive:true,force:true}); }
});

test('waitingForThread surfaces live Antigravity, Claude Desktop, and Codex waiting choice cards', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kh-wb-wait-'));
  try {
    const agThreads = new Map([['ag-1', {
      waiting: { kind: 'question', requestId: 'req-ag', summary: '选一个方案', questions: [{ question: '使用哪个？', options: [{ label: '方案A' }, { label: '方案B' }] }] },
    }]]);
    const clThreads = new Map([['cl-1', {
      waitingCategory: 'prompt',
      waitingDetail: { kind: 'permission', requestId: 'req-cl', summary: '允许执行命令吗' },
    }]]);
    const codexWait = new Map([['cx-1', {
      kind: 'question', requestId: 'req-cx', summary: 'Codex 询问', canSkip: true,
      questions: [{ id: 'q1', question: '继续吗？', options: [{ label: '继续' }, { label: '取消' }] }],
    }]]);
    const wb = new WorkbenchApi({
      config: {},
      antigravityThreads: agThreads,
      claudeThreads: clThreads,
      codexWaiting: codexWait,
    }, { configDir: dir });

    assert.equal(wb.waitingForThread('ag-1')?.requestId, 'req-ag');
    assert.equal(wb.waitingForThread('ag-1')?.questions?.length, 1);
    assert.equal(wb.waitingForThread('cl-1')?.kind, 'permission');
    assert.equal(wb.waitingForThread('cx-1')?.canSkip, true);

    wb.onConnectorEmit('thread.status', 'ag-1', { status: 'desktop_waiting', backend: 'antigravity' });
    assert.ok(wb.events.some((e) => e.type === 'question.updated' && e.threadId === 'ag-1' && e.payload.requestId === 'req-ag'));

    agThreads.get('ag-1').waiting = null;
    wb.onConnectorEmit('thread.status', 'ag-1', { status: 'desktop_running', backend: 'antigravity' });
    assert.ok(wb.events.some((e) => e.type === 'question.updated' && e.threadId === 'ag-1' && e.payload.cleared === true));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('desktop history reunites Codex image echoes with the sending bubble across both request formats', () => {
  const wb = new WorkbenchApi({ config: {} });
  const uuid = '65b87dcd-c86a-4c90-bd19-6690744b3c20';
  const images = ['data:image/png;base64,YQ=='];
  const formats = [
    [`wb-${uuid}`, `看图\n\n[KH_LINK_REQUEST_ID:wb-${uuid}]`],
    [uuid, require('../src/request-marker').withRequestMarker('看图', uuid)],
  ];
  for (const [requestId, text] of formats) {
    const item = { type: 'userMessage', text, images };
    assert.deepEqual(wb.desktopHistoryMessage(item), { ...item, text: '看图', requestId });
  }
});

test('new Pi tasks query the native model list when no conversation has warmed it', async () => {
  const wb = new WorkbenchApi({ config: {}, command: async payload => {
    assert.equal(payload.action, 'pi.models.list');
    assert.equal(payload.args.backend, 'pi');
    return { models: [{ id: 'provider/model', label: '示例模型' }] };
  } });
  const options = await wb.readBackendOptions('pi');
  assert.deepEqual(options.models, [{ id: 'provider/model', label: '示例模型', efforts: [] }]);
});

test('并行协作: each member is told what it owns; changed files are recorded and overlaps flagged without any model call', async () => {
  await ready();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kh-wb-team-'));
  const proj = path.join(dir, 'todo-app');
  fs.mkdirSync(path.join(proj, '.git', 'info'), { recursive: true });
  fs.mkdirSync(path.join(proj, 'src'), { recursive: true });
  try {
    const key = makeKey();
    const config = { accountKey: key, deviceId: 'pc-1', workspace: proj, configFile: path.join(dir, 'config.json') };
    const dh = new DirectHistory(path.join(dir, 'hist'), config);
    await dh.ready;
    for (const id of ['t-a', 't-b']) {
      await dh.put('/api/v2/history/threads', { id, updatedAt: 1, ...encryptJson(key, 'history.thread', id, id, { id, backend: 'codex', title: id, cwd: path.join(proj, 'src'), updatedAt: 1 }) });
    }
    let order = 10;
    const turn = async (id, files) => {
      const items = [
        { type: 'userMessage', text: '做' },
        { type: 'fileChange', text: files.map((f) => `修改 ${f}`).join('\n') },
        { type: 'agentMessage', text: '好了' },
      ].map((it) => { order += 1; return { id: `${id}-${order}`, order, createdAt: order, ...encryptJson(key, 'history.item', id, `${id}-${order}`, { ...it, createdAt: order }) }; });
      await dh.put(`/api/v2/history/threads/${id}/items`, { items });
    };
    const sent = [];
    const wb = new WorkbenchApi({ config, directHistory: dh, threadBackendId: () => 'codex', handleCommand: async (p) => { sent.push(p); return {}; } }, { configDir: dir });
    wb.settleMs = 50;
    const record = wb.maybeTriggerAutoRelay.bind(wb);
    let recording;
    wb.maybeTriggerAutoRelay = (id) => (recording = record(id));
    const finish = async (id) => {
      recording = undefined;
      wb.onConnectorEmit('thread.status', id, { status: 'running' });
      wb.onConnectorEmit('thread.status', id, { status: 'idle' });
      assert.ok(recording, 'a busy-to-idle transition schedules the member turn');
      await recording;
    };
    const grp = wb.createGroup({ name: '待办应用', mode: 'teamwork', members: [
      { threadId: 't-a', role: '存储', roleNote: '数据读写', scope: 'src/store.js' },
      { threadId: 't-b', role: '命令行', roleNote: '命令和输出', scope: 'src/cli.js' },
    ] });
    assert.equal(grp.mode, 'teamwork');

    await assert.rejects(() => wb.sendToGroup(grp.id, { text: '大家一起做' }), /先选择发给哪位成员/);
    await wb.sendToGroup(grp.id, { targetThreadIds: ['t-a'], text: '实现 add 和 list' });
    assert.equal(sent.length, 1);
    assert.match(sent[0].args.text, /【并行协作 · 待办应用】你是「存储」，负责：数据读写，负责范围：src\/store\.js/);
    assert.match(sent[0].args.text, /COLLAB\.md/);
    assert.match(sent[0].args.text, /实现 add 和 list$/);
    assert.ok(sent[0].args.text.length < 400, 'one short line, not the document');

    const docDir = fs.readdirSync(path.join(proj, '.khlink', 'groups'))[0];
    const base = path.join(proj, '.khlink', 'groups', docDir);
    assert.ok(fs.existsSync(wb.memberNoteFile(base, grp.members[0], grp)));
    assert.match(fs.readFileSync(path.join(proj, '.git', 'info', 'exclude'), 'utf8'), /^\.khlink\/$/m);

    await turn('t-a', [path.join(proj, 'src', 'store.js')]);
    await finish('t-a');
    assert.deepEqual(grp.conflicts || [], []);
    await turn('t-b', [path.join(proj, 'src', 'cli.js'), path.join(proj, 'src', 'store.js')]);
    await finish('t-b');
    assert.deepEqual(grp.conflicts.map((c) => [c.file, c.kind, c.roles.join('、')]), [['src/store.js', 'both', '存储、命令行']]);
    const doc = fs.readFileSync(path.join(base, 'COLLAB.md'), 'utf8');
    assert.match(doc, /\| 存储 \| Codex \| 数据读写 \| src\/store\.js \|/);
    assert.match(doc, /`src\/store\.js`：存储、命令行 都改过/);
    assert.match(doc, /命令行：改了 `src\/cli\.js`、`src\/store\.js`/);
    assert.ok(fs.existsSync(path.join(dir, 'workbench-groups', grp.id, 'COLLAB.md')), 'a copy in the connector folder');
    const lines = fs.readFileSync(path.join(base, 'log.jsonl'), 'utf8').trim().split('\n');
    assert.equal(lines.length, 2);
    assert.equal(sent.length, 1, 'recording a turn sends nothing');

    wb.updateGroup(grp.id, { clearConflicts: true });
    assert.deepEqual(grp.conflicts, []);
    const info = await wb.collabInfo(grp.id);
    assert.equal(info.file, path.join(base, 'COLLAB.md'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('teamwork reconciles late file events into the original turn without reviving cleared conflicts', async t => {
  await ready();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kh-wb-late-teamwork-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const proj = path.join(dir, 'project');
  fs.mkdirSync(path.join(proj, '.git', 'info'), { recursive: true });
  const key = makeKey();
  const config = { accountKey: key, deviceId: 'pc-1', workspace: proj, configFile: path.join(dir, 'config.json') };
  const dh = new DirectHistory(path.join(dir, 'history'), config);
  await dh.ready;
  for (const id of ['a', 'b']) {
    await dh.put('/api/v2/history/threads', { id, updatedAt: 1,
      ...encryptJson(key, 'history.thread', id, id, { id, backend: 'codex', title: id, cwd: proj, updatedAt: 1 }) });
  }
  const wb = new WorkbenchApi({ config, directHistory: dh }, { configDir: dir });
  wb.settleMs = 0;
  wb.teamworkReconcileMs = 60000;
  dh.onItemsWritten = (id, count) => wb.onHistoryWritten(id, count);
  t.after(() => { for (const timer of wb._teamworkReconcileTimers.values()) clearTimeout(timer); });
  const write = async (thread, entries) => dh.put(`/api/v2/history/threads/${thread}/items`, {
    items: entries.map(([id, order, value]) => ({ id, order, createdAt: order,
      ...encryptJson(key, 'history.item', thread, id, { ...value, createdAt: order }) })),
  });
  const group = wb.createGroup({ name: '协作', mode: 'teamwork', members: [
    { threadId: 'a', role: '实现', scope: 'shared.txt' },
    { threadId: 'b', role: '复核', scope: 'review.txt' },
  ] });
  await write('a', [['a-user-1', 10, { type: 'userMessage', text: '实现' }],
    ['a-command-1', 11, { type: 'commandExecution', text: '运行命令', status: 'completed' }],
    ['a-reply-1', 14, { type: 'agentMessage', text: '完成' }]]);
  await wb.recordTeamworkTurn(group, group.members[0]);
  assert.equal(group.teamworkLog[0].turnUserId, 'a-user-1');
  assert.deepEqual(group.teamworkLog[0].files, []);
  const where = await wb.collabDir(group);
  let doc = fs.readFileSync(path.join(where.dir, 'COLLAB.md'), 'utf8');
  assert.match(doc, /未检测到文件变更/);
  assert.match(doc, /命令执行等方式可能不会提供文件记录/);
  assert.doesNotMatch(doc, /没改文件/);

  // A second turn is already present when an old file event finally arrives.
  await write('a', [['a-user-2', 20, { type: 'userMessage', text: '再核对' }],
    ['a-reply-2', 21, { type: 'agentMessage', text: '已核对' }]]);
  await wb.recordTeamworkTurn(group, group.members[0]);
  await write('b', [['b-user-1', 10, { type: 'userMessage', text: '复核' }],
    ['b-file-1', 11, { type: 'fileChange', text: '修改 shared.txt' }],
    ['b-reply-1', 12, { type: 'agentMessage', text: '完成' }]]);
  await wb.recordTeamworkTurn(group, group.members[1]);
  assert.equal(group.conflicts[0].kind, 'scope');
  wb.teamworkReconcileMs = 5;
  await write('a', [['a-late-file', 12, { type: 'fileChange', text: '修改 shared.txt' }]]);
  for (let i = 0; i < 100 && !group.teamworkLog[0].files.length; i++) {
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  assert.deepEqual(group.teamworkLog[0].files, ['shared.txt']);
  assert.deepEqual(group.teamworkLog[1].files, []);
  assert.equal(group.conflicts[0].kind, 'both');
  assert.deepEqual(new Set(group.conflicts[0].roles), new Set(['实现', '复核']));
  doc = fs.readFileSync(path.join(where.dir, 'COLLAB.md'), 'utf8');
  assert.match(doc, /实现、复核 都改过|复核、实现 都改过/);
  const lineCount = fs.readFileSync(path.join(where.dir, 'log.jsonl'), 'utf8').trim().split('\n').length;
  wb.updateGroup(group.id, { clearConflicts: true });
  await wb.reconcileTeamworkHistory('a');
  assert.deepEqual(group.conflicts, []);
  assert.equal(fs.readFileSync(path.join(where.dir, 'log.jsonl'), 'utf8').trim().split('\n').length, lineCount);
});

test('group.json: export carries configuration only; import checks it, starts new members with their task and wires the mode', async () => {
  await ready();
  const { validateGroupSpec } = require('../src/workbench-api');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kh-wb-spec-'));
  const proj = path.join(dir, 'app');
  fs.mkdirSync(path.join(proj, '.git', 'info'), { recursive: true });
  try {
    // Pure checks first.
    const threads = [{ id: 't-a', backend: 'codex', title: '老会话', cwd: proj }];
    assert.match(validateGroupSpec('{oops', threads).errors[0], /不是有效的 JSON/);
    const wrapped = '下面是群配置：\n```json\n{"name":"包着的","members":[{"role":"甲","threadId":"t-a"}]}\n```\n导入就行';
    assert.equal(validateGroupSpec(wrapped, threads).spec?.name, '包着的', 'JSON inside a ```json block');
    assert.equal(validateGroupSpec('配置：{"name":"裸的","members":[{"role":"甲","threadId":"t-a"}]} 好了', threads).spec?.name, '裸的');
    const bad = validateGroupSpec({ name: '', mode: 'nope', members: [
      { role: 'A', agent: 'robot', cwd: proj }, { role: 'A', agent: 'codex' }, { role: 'C', threadId: 'missing' },
      { role: 'D', agent: 'codex', cwd: proj, permission: 'bypassPermissions' },
    ] }, threads);
    for (const re of [/缺少群名/, /不认识的协作方式/, /不认识的智能体 robot/, /角色「A」重复/, /新建会话需要项目目录/, /找不到会话 missing/, /没有权限模式 bypassPermissions/]) {
      assert.ok(bad.errors.some((e) => re.test(e)), `expected ${re}: ${bad.errors.join(' | ')}`);
    }
    const ok = validateGroupSpec({ name: '新群', mode: 'teamwork', cwd: proj, members: [
      { role: '老成员', threadId: 't-a', task: '继续做' },
      { role: '新成员', agent: 'codex', model: 'gpt-6-luna', effort: 'medium', permission: 'yolo', scope: 'src/', task: '写接口' },
    ] }, threads);
    assert.deepEqual(ok.errors, []);
    assert.deepEqual(ok.plan.map((x) => [x.role, x.action, x.agent]), [['老成员', 'use', 'codex'], ['新成员', 'new', 'codex']]);
    assert.ok(ok.warnings.some((w) => /完全|整台电脑/.test(w)), 'a risky permission is called out');

    // Import end to end.
    const key = makeKey();
    const config = { accountKey: key, deviceId: 'pc-1', workspace: proj, configFile: path.join(dir, 'config.json') };
    const dh = new DirectHistory(path.join(dir, 'hist'), config);
    await dh.ready;
    await dh.put('/api/v2/history/threads', { id: 't-a', updatedAt: 1, ...encryptJson(key, 'history.thread', 't-a', 't-a', { id: 't-a', backend: 'codex', title: '老会话', cwd: proj, updatedAt: 1 }) });
    const sent = [];
    let n = 0;
    const wb = new WorkbenchApi({
      config, directHistory: dh, threadBackendId: () => 'codex',
      handleCommand: async (p) => { sent.push(p); if (p.action === 'thread.newWithTurn') { n += 1; return { threadId: `t-new-${n}` }; } return {}; },
    }, { configDir: dir });
    wb.rawCommand = async (action, tid, args) => { sent.push({ action, threadId: tid, args }); return {}; };
    const text = JSON.stringify({ name: '新群', mode: 'teamwork', cwd: proj, goal: '做个小工具', members: [
      { role: '老成员', threadId: 't-a', model: 'gpt-6-sol', task: '继续做' },
      { role: '新成员', agent: 'codex', model: 'gpt-6-luna', effort: 'medium', scope: 'src/', note: '接口', task: '写接口' },
    ] });
    const preview = await wb.previewGroupSpec(text);
    assert.equal(sent.length, 0, 'a preview sends nothing');
    assert.equal(preview.plan.length, 2);

    const res = await wb.importGroupSpec(text);
    const g = res.group;
    assert.equal(g.mode, 'teamwork');
    assert.deepEqual(g.members.map((m) => [m.role, m.threadId, m.scope]), [['老成员', 't-a', ''], ['新成员', 't-new-1', 'src/']]);
    const created = sent.find((p) => p.action === 'thread.newWithTurn');
    assert.equal(created.args.model, 'gpt-6-luna');
    assert.equal(created.args.effort, 'medium');
    assert.match(created.args.text, /^写接口/, 'the role\'s own task comes first (it names the conversation)');
    assert.match(created.args.text, /【并行协作 · 新群】你是「新成员」/);
    assert.ok(sent.some((p) => p.action === 'settings.set' && p.threadId === 't-a' && p.args.settings.model === 'gpt-6-sol'));
    const task = sent.find((p) => p.action === 'turn.start' && p.threadId === 't-a');
    assert.match(task.args.text, /继续做$/);
    assert.deepEqual(res.failed, []);

    // Export round trip: group.json beside COLLAB.md, no messages or run state.
    const out = await wb.exportGroupSpec(g.id);
    assert.ok(fs.existsSync(out.file));
    assert.match(out.file, /\.khlink[\\/]groups[\\/].+[\\/]group\.json$/);
    const spec = JSON.parse(fs.readFileSync(out.file, 'utf8'));
    assert.equal(spec.name, '新群');
    assert.equal(spec.cwd, proj);
    assert.deepEqual(spec.members.map((m) => m.role), ['老成员', '新成员']);
    assert.equal(spec.members[1].scope, 'src/');
    for (const k of ['log', 'conflicts', 'pendingRelays', 'teamworkLog', 'changes']) assert.equal(spec[k], undefined);
    assert.deepEqual(validateGroupSpec(out.text, [{ id: 't-a', backend: 'codex', cwd: proj }, { id: 't-new-1', backend: 'codex', cwd: proj }]).errors, []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the workbench reads the new host catalog immediately after a Codex handover', async () => {
  const codex = { host: {}, request: async () => ({ data: [{ id: 'old' }] }) };
  const wb = new WorkbenchApi({ config: {}, codex });
  assert.deepEqual((await wb.codexModels()).map((m) => m.id), ['old']);
  codex.request = async () => ({ data: [{ id: 'new' }] });
  assert.deepEqual((await wb.codexModels()).map((m) => m.id), ['old']);
  codex.host = {};
  assert.deepEqual((await wb.codexModels()).map((m) => m.id), ['new']);
});

test('an Antigravity conversation read before its thread table loads still shows Antigravity models', async t => {
  await ready();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kh-ag-settings-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const key = crypto.randomBytes(32), config = { accountKey: key, deviceId: 'local' };
  const dh = new DirectHistory(path.join(dir, 'hist'), config);
  await dh.ready;
  await dh.put('/api/v2/history/threads', { id: 'ag-1', updatedAt: 1, ...encryptJson(key, 'history.thread', 'ag-1', 'ag-1', { id: 'ag-1', backend: 'antigravity', title: 'xiaohai', updatedAt: 1 }) });
  const calls = [];
  const wb = new WorkbenchApi({
    config, directHistory: dh,
    // Connector just restarted: the Antigravity thread table is not loaded yet.
    threadBackendId: () => 'codex',
    agentSyncsPending: true,
    codex: { request: async () => ({ data: [{ model: 'gpt-6.3-astra', displayName: 'GPT-6.3-Astra' }] }) },
    handleCommand: async (p) => { calls.push(p); return p.args?.backend === 'antigravity' && !wb.connector.agentSyncsPending ? { catalog: { groups: [{ id: 'g', name: 'Gemini', models: [{ id: 'gemini-4-neon', name: 'Gemini 4 Neon' }] }] } } : {}; },
  }, { configDir: dir });
  wb.effectiveDriverMode = () => 'foreground';
  // ...and the Antigravity backend itself starts a moment later.
  setTimeout(() => { wb.connector.agentSyncsPending = false; }, 300);
  const ag = await wb.readMemberSettings('ag-1');
  assert.equal(ag.backend, 'antigravity', JSON.stringify(ag));
  assert.equal(ag.error, null, ag.error);
  assert.deepEqual(ag.models.map(m => m.id), ['g/gemini-4-neon']);
  const cx = await wb.readMemberSettings('cx-unknown');
  assert.equal(cx.backend, 'codex');
});
