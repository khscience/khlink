'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { WorkbenchApi, validateGroupSpec, parseDispatch } = require('../src/workbench-api');

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'khlink-member-'));
  const configDir = path.join(root, 'config');
  fs.mkdirSync(configDir);
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const api = new WorkbenchApi({}, { configDir });
  api.readLocalThreads = async () => [];
  api.readLocalItems = async () => ({ items: [] });
  return { root, configDir, api };
}

const members = ['小白', '小张', '小林'].map((name, i) => ({
  name, role: '实现工程师', threadId: 'thread-' + i, backend: 'codex'
}));

test('group names stay unique across create, rename, concurrent add and older clients', async t => {
  const { api } = fixture(t);
  const input = { name: '分工', members };
  assert.throws(() => api.createGroup({ ...input, members: [{ ...members[0], name: 'Alice' }, { ...members[1], name: ' ＡＬＩＣＥ ' }] }), /名称.*已被使用/);
  assert.equal(api.groups.length, 0);
  const group = api.createGroup(input);
  const originalFile = group.members[1].noteFile;
  assert.throws(() => api.updateGroup(group.id, { name: '不应保存', members: members.map(m => ({ ...m, name: '小白' })) }), /名称/);
  assert.equal(group.name, '分工');
  api.updateMember(group.id, members[1].threadId, { name: '小周' });
  api.updateGroup(group.id, { members: members.map(({ name, ...oldClient }) => oldClient) });
  assert.equal(group.members[1].name, '小周');
  assert.equal(group.members[1].noteFile, originalFile);
  let done;
  api.dispatchCommand = () => new Promise(resolve => { done = resolve; });
  const starting = api.addNewMember(group.id, { name: '小陈', role: '实现工程师', backend: 'codex' });
  await assert.rejects(api.addNewMember(group.id, { name: ' 小陈 ', role: '审稿人' }), /已被使用/);
  assert.throws(() => api.updateMember(group.id, members[1].threadId, { name: '小陈' }), /已被使用/);
  done({ result: { threadId: 'fourth' } });
  await starting;
  assert.equal(group.members.at(-1).name, '小陈');
  assert.deepEqual(api.loadGroups()[0].members, group.members);
});

test('joining existing chats composes across devices, preserves their identity and never starts a turn', async t => {
  const { api } = fixture(t);
  const { MobileWorkbench } = require('../src/mobile-workbench');
  const phone = new MobileWorkbench(api);
  const threads = [
    {id:'design', backend:'claude'}, {id:'review', backend:'codex'},
    {id:'more', backend:'hermes'}, {id:'old', backend:'codex', archived:true},
  ];
  api.readLocalThreads = async ({ threadIds }) => threads.filter(thread => threadIds.has(thread.id));
  api.dispatchCommand = () => assert.fail('adding an existing chat must not contact the agent');
  const group = api.createGroup({ name:'验收', members:[members[0]] });
  const route = '/workbench/groups/' + group.id + '/members';
  const local = body => api.routeRequest('POST', new URL(route, 'http://localhost'), async () => body);
  const mobile = (body, claudeEnabled = true) => phone.handle('paired-phone', {method:'POST', route, body, claudeEnabled});
  const design = { threadId:'design', name:'小蓝', role:'设计', backend:'codex' };
  await assert.rejects(mobile(design, false), /开启 Claude/);
  await Promise.all([local(design), mobile({threadId:'review', name:'小安', role:'复核'}), mobile(design)]);
  assert.deepEqual(group.members.map(m => m.threadId).sort(), ['design','review','thread-0']);
  assert.equal(group.members.find(m => m.threadId === 'design').backend, 'claude');
  assert.equal(group.log.filter(entry => entry.text.includes('加入群组')).length, 2);
  assert.deepEqual(api.loadGroups()[0].members, group.members);
  for (const id of ['old', 'deleted']) await assert.rejects(local({threadId:id}), /已归档或找不到/);
  await assert.rejects(local({threadId:'more', name:'小蓝'}), /已被使用/);
  const before = JSON.stringify(group);
  api.saveGroups = ({ required }) => { assert.ok(required); throw new Error('磁盘写入失败'); };
  await assert.rejects(local({threadId:'more', name:'小新'}), /磁盘写入失败/);
  assert.equal(JSON.stringify(group), before);
});

test('a legacy shared note is preserved once, with separate stable files for future notes', async t => {
  const {root, configDir, api} = fixture(t);
  const group = { id: 'grp-abcd', name: '旧群', mode: 'teamwork', docRoot: root, docFolder: 'old', members: members.map(({name, ...m}) => m) };
  fs.writeFileSync(api.groupsFile, JSON.stringify({groups:[group]}));
  const dir = path.join(root,'.khlink','groups','old');
  fs.mkdirSync(path.join(dir,'members'), {recursive:true});
  const old = path.join(dir,'members','实现工程师.md');
  fs.writeFileSync(old, '三人旧留言，归属未知');
  const migrated = new WorkbenchApi({}, {configDir});
  const g = migrated.groups[0];
  const files = g.members.map(m => migrated.memberNoteFile(dir,m,g));
  assert.equal(new Set(files).size,3);
  assert.equal(new Set(g.members.map(m => m.name)).size,3);
  assert.ok(!files.includes(old));
  await migrated.writeCollabDoc(g);
  fs.appendFileSync(files[0], '只属于第一位的进度\n');
  migrated.updateMember(g.id,g.members[0].threadId,{name:'小白',role:'审稿人'});
  await migrated.writeCollabDoc(g);
  assert.equal(migrated.memberNoteFile(dir,g.members[0],g),files[0]);
  const doc = fs.readFileSync(path.join(dir,'COLLAB.md'),'utf8');
  assert.equal(doc.split('只属于第一位的进度').length,2);
  assert.equal(doc.split('旧版共用留言').length,2);
  assert.equal(fs.readFileSync(old,'utf8'),'三人旧留言，归属未知');
  assert.deepEqual(new WorkbenchApi({}, {configDir}).groups[0].members,g.members);
});

test('plans, pipeline order, supervisor dispatch and exported configurations address names', async t => {
  const {root, api} = fixture(t);
  const threads = members.map(m => ({id:m.threadId, backend:m.backend, cwd:root}));
  api.readLocalThreads = async () => threads;
  const spec = { name:'研发', mode:'pipeline', goal:'合作完成', cwd:root, pipeline:['小张','小白','小林'],
    members:members.map(m=>({...m,agent:'codex'})) };
  const checked = validateGroupSpec(spec,threads);
  assert.deepEqual(checked.errors,[]);
  assert.ok(validateGroupSpec({...spec, mode:'supervisor',supervisor:'实现工程师'},threads).errors.length);
  const {group} = await api.importGroupSpec(JSON.stringify(spec));
  assert.deepEqual(group.pipelineOrder,['thread-1','thread-0','thread-2']);
  const saved = await api.groupSpec(group.id);
  assert.deepEqual(saved.pipeline,spec.pipeline);
  assert.deepEqual(saved.members.map(m=>m.name),members.map(m=>m.name));
  assert.deepEqual(validateGroupSpec(saved,threads).errors,[]);
  const actions = parseDispatch('【派给 @小张】更新界面\n【派给 @实现工程师】检查',group.members);
  assert.deepEqual(actions.map(a=>a.toThreadId),['thread-1',null]);
  const ai = api.prepareGroupPlan({...spec, mode:'teamwork', pipeline:[], members:spec.members.map(m=>({...m,task:'整理接口'}))},root,['codex']);
  assert.deepEqual(ai.definition.members.map(m=>m.name),members.map(m=>m.name));
  assert.deepEqual(ai.preview.files.slice(-3),['members/01-小白.md','members/02-小张.md','members/03-小林.md']);
});

test('communication events identify only the actual route, overlap independently, and retire on failure', async t => {
  const {api} = fixture(t);
  const g = api.createGroup({name:'协作',mode:'teamwork',members});
  api.teamworkNotes = async () => new Map();
  api.handoffContext = async () => null;
  api.isForegroundMember = () => false;
  const pending = new Map();
  api.dispatchCommand = ({threadId})=>new Promise((resolve,reject)=>pending.set(threadId,{resolve,reject}));
  const dispatch = api.sendToGroup(g.id,{targetThreadIds:['thread-0'],text:'看看进度'});
  const handoff = api.sendToGroup(g.id,{targetThreadIds:['thread-2'],handoffFrom:{threadId:'thread-1',role:'小张',text:'交给小林'}});
  await new Promise(resolve=>setImmediate(resolve));
  const snapshot = await api.groupTimeline(g.id);
  assert.deepEqual(snapshot.transfers.map(s=>[s.fromThreadId,s.toThreadId]),[[null,'thread-0'],['thread-1','thread-2']]);
  pending.get('thread-2').reject(Error('离线'));
  await handoff;
  assert.deepEqual([...api.activeTransfers.values()].map(e=>e.toThreadId),['thread-0']);
  pending.get('thread-0').resolve({result:{accepted:true}});
  await dispatch;
  assert.equal((await api.groupTimeline(g.id)).transfers.length,0);
  const events = api.events.filter(e=>e.type==='group.communication').map(e=>e.payload);
  assert.deepEqual(events.map(e=>e.phase),['start','start','failed','finish']);
  assert.equal(events[0].id,events[3].id);
  assert.equal(events[1].id,events[2].id);
  assert.ok(events.every(e=>!('text' in e) && e.groupId===g.id));
});
