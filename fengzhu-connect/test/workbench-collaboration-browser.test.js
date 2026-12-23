const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { WorkbenchApi } = require('../src/workbench-api');
const { MobileWorkbench } = require('../src/mobile-workbench');
const unpack = (reply) => reply?.gzip ? JSON.parse(require('node:zlib').gunzipSync(Buffer.from(reply.gzip, 'base64'))) : reply?.value;
const { ready } = require('../src/crypto');
const crypto = require('node:crypto');

test('collaboration documents and activity are shared with phones and restricted to the group', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kh-collab-browser-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const dir = path.join(root, '.khlink', 'groups', 'group-a');
  fs.mkdirSync(path.join(dir, 'members'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'COLLAB.md'), '# 合作');
  fs.writeFileSync(path.join(dir, 'members', '甲.md'), '成员留言');
  fs.writeFileSync(path.join(dir, 'log.jsonl'), JSON.stringify({ id: 'task', at: 3, name: '甲', commands: 2 }) + '\n');
  fs.writeFileSync(path.join(root, 'secret.md'), 'outside');
  fs.writeFileSync(path.join(dir, 'large.txt'), Buffer.alloc(2 * 1024 * 1024 + 1));
  const api = new WorkbenchApi({ config: {}, threadBackendId: () => 'codex' });
  api.groups = [{ id: 'grp-a', name: '群', mode: 'teamwork', docRoot: root, docFolder: 'group-a',
    members: [], log: [{ id: 'send', at: 4, fromName: '甲', text: '已转交乙' }], teamworkLog: [] }];
  const phone = new MobileWorkbench(api);
  const get = async route => unpack(await phone.handle('paired-phone', { method: 'GET', route }));
  const base = '/workbench/groups/grp-a/collab';
  const overview = await get(base + '/overview');
  assert.deepEqual(overview.documents.map(d => d.path), ['COLLAB.md', 'large.txt', 'log.jsonl', 'members/甲.md']);
  assert.equal(overview.communication[0].text, '已转交乙');
  assert.equal(overview.teamwork[0].commands, 2);
  assert.equal((await get(base + '/document?path=' + encodeURIComponent('members/甲.md'))).content, '成员留言');
  await assert.rejects(get(base + '/document?path=' + encodeURIComponent('../secret.md')), /找不到/);
  await assert.rejects(get(base + '/document?path=large.txt'), /过大/);
  await assert.rejects(get('/workbench/groups/grp-missing/collab/overview'), /找不到/);
  try {
    fs.symlinkSync(path.join(root, 'secret.md'), path.join(dir, 'escape.md'), 'file');
    const next = await get(base + '/overview');
    assert.ok(!next.documents.some(d => d.path === 'escape.md'));
    await assert.rejects(get(base + '/document?path=escape.md'), /找不到/);
  } catch (error) {
    if (error.code !== 'EPERM' && error.code !== 'EACCES') throw error;
  }
  api.groups[0].docRoot = path.join(root, 'missing');
  const legacy = await get(base + '/overview');
  assert.equal(legacy.directoryAvailable, false);
  assert.equal(legacy.communication[0].text, '已转交乙');
});

test('new communication bodies are encrypted, scoped to the account and restored after restart', async t => {
  await ready();
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kh-collab-private-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const key = crypto.randomBytes(32);
  const connector = { config: { accountKey: key }, threadBackendId: () => 'codex' };
  const api = new WorkbenchApi(connector, { configDir: root });
  const group = { id: 'grp-private', members: [{threadId:'a'}, {threadId:'b'}], log: [], teamworkLog: [] };
  api.groups = [group];
  api.dispatchCommand = async ({ threadId }) => {
    if (threadId === 'b') throw new Error('未送达');
    return { result: { accepted: true } };
  };
  const sent = await api.deliver(group, [{ threadId:'a', text:'私密交接内容' }, { threadId:'b', text:'失败目标' }]);
  assert.equal(sent.communicationLogSaved, true);
  const encryptedFile = api.communicationFile(group.id);
  assert.ok(!fs.readFileSync(encryptedFile, 'utf8').includes('私密交接内容'));
  const reopened = new WorkbenchApi(connector, { configDir: root });
  reopened.groups = [group];
  const overview = await reopened.collaborationOverview(group.id);
  assert.deepEqual(overview.communication[0].deliveries, [{threadId:'a',text:'私密交接内容',truncated:false}]);
  connector.config.accountKey = crypto.randomBytes(32);
  assert.deepEqual((await reopened.collaborationOverview(group.id)).communication[0].deliveries, undefined);
  connector.config.accountKey = key;
  fs.writeFileSync(encryptedFile, '{}');
  assert.equal((await reopened.collaborationOverview(group.id)).communicationReadError, true);
  assert.equal(reopened.recordCommunication(group, {id:'bad'}, [{threadId:'a',text:'不应覆盖原文件'}]), false);
  assert.equal(fs.readFileSync(encryptedFile, 'utf8'), '{}');
});
