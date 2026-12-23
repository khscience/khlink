const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { WorkbenchApi } = require('../src/workbench-api');
const { MobileWorkbench } = require('../src/mobile-workbench');
const unpack = (reply) => reply?.gzip ? JSON.parse(require('node:zlib').gunzipSync(Buffer.from(reply.gzip, 'base64'))) : reply?.value;

test('phone can organize a group without editing or archiving its member conversations', async t => {
  const configDir = fs.mkdtempSync(path.join(os.tmpdir(), 'khlink-list-'));
  t.after(() => fs.rmSync(configDir, { recursive: true, force: true }));
  const connector = { config: {}, threadBackendId: () => 'codex', command() { assert.fail('No member command expected'); } };
  const api = new WorkbenchApi(connector, { configDir });
  api.writeCollabDoc = async () => {};
  const group = api.createGroup({ name: '旧群名', members: [{ threadId: 'a' }, { threadId: 'b' }] });
  const members = structuredClone(group.members);
  const oldFolder = api.groupDocFolder(group);
  const oldActivity = group.updatedAt;
  const phone = new MobileWorkbench(api);
  const route = '/workbench/groups/' + group.id;
  const call = async (method, route, body) => unpack(await phone.handle('phone', { method, route, body }));
  assert.equal((await call('GET', '/workbench/bootstrap')).groupListActions, true);
  await call('PATCH', route, { pinned: true });
  await call('PATCH', route, { name: '新群名' });
  await call('PATCH', route, { archived: true });
  assert.equal(group.updatedAt, oldActivity);
  assert.equal((await call('GET', '/workbench/groups')).groups.length, 0);
  assert.equal((await call('GET', '/workbench/bootstrap')).groups.length, 0);
  const [archived] = (await call('GET', '/workbench/groups?archived=1')).groups;
  assert.deepEqual(archived.members, members);
  assert.equal(archived.name, '新群名');
  assert.equal(archived.pinned, true);
  assert.equal(archived.docFolder, oldFolder);
  const restarted = new WorkbenchApi(connector, { configDir });
  assert.equal(restarted.groups[0].archived, true);
  assert.deepEqual(restarted.groups[0].members, members);
  await call('PATCH', route, { archived: false });
  assert.equal((await call('GET', '/workbench/groups')).groups[0].id, group.id);
  const seq = api.seq;
  assert.throws(() => api.updateGroup(group.id, { pinned: 'true' }), /状态无效/);
  assert.throws(() => api.updateGroup(group.id, { name: '  ' }), /群名称/);
  api.groupsFile = configDir; // Can't replace a directory with a JSON file.
  await assert.rejects(call('PATCH', route, { pinned: false, name: '落盘失败', goal: '新目标' }));
  assert.equal(group.pinned, true);
  assert.equal(group.name, '新群名');
  assert.equal(api.seq, seq);
});

test('phone forwards a conversation rename with the backend name argument', async () => {
  let received;
  const api = new WorkbenchApi({ config: {}, threadBackendId: () => 'codex',
    command(payload) { received = payload; return { name: payload.args.name }; } });
  const phone = new MobileWorkbench(api);
  const call = body => phone.handle('p', { method: 'POST', route: '/workbench/command', body });
  const body = { action: 'thread.rename', threadId: 'old-chat', args: { threadId: 'old-chat', name: '周三记录' } };
  await call(body);
  assert.equal(received.action, 'thread.rename');
  assert.equal(received.args.name, '周三记录');
  await assert.rejects(call({ ...body, threadId: 'another-chat' }), /编号不一致/);
  await assert.rejects(call({ ...body, args: { ...body.args, extra: 1 } }), /不支持/);
});
