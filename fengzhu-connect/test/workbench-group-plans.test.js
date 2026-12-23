'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');
const { WorkbenchApi } = require('../src/workbench-api');

const sample = {
  name: '展览', goal: '交付一份展品清单', brief: '双方复核，确认后发布。', mode: 'teamwork', pipeline: [],
  members: [
    { role: '清单', agent: 'codex', task: '准备清单', scope: '作品资料', permission: 'yolo', cwd: '/untrusted', threadId: 'untrusted' },
    { role: '核对', agent: 'codex', task: '核对遗漏', scope: '核对清单' },
  ],
};
const tick = () => new Promise(resolve => setImmediate(resolve));
const request = (wb, method, route, body = {}, claudeEnabled = true) =>
  wb.routeRequest(method, new URL(route, 'http://localhost'), async () => body, { claudeEnabled });
function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'khlink-workbench-plans-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const configDir = path.join(root, 'settings');
  const cwd = path.join(root, 'project');
  fs.mkdirSync(cwd);
  return { cwd, configDir };
}

test('AI generation, confirmed creation and restart recovery share one receipt', async t => {
  const { configDir, cwd } = fixture(t);
  let release, calls = 0, creates = 0;
  const wb = new WorkbenchApi({ config: {} }, { configDir, generateGroupPlan: async args => {
    calls++; assert.deepEqual(args.agents, ['codex']); assert.equal(args.cwd, undefined);
    return new Promise(resolve => { release = resolve; });
  } });
  const options = { requestId: 'test-1', cwd, requirement: '做一份展品清单' };
  const base = '/workbench/group-plans';
  const a = await request(wb, 'POST', base, options);
  assert.deepEqual(await request(wb, 'POST', base, options), a);
  assert.equal(a.status, 'planning'); assert.equal(calls, 1);
  const route = base + '/' + a.id;
  await assert.rejects(request(wb, 'POST', base, { ...options, requirement: '别的需求' }), /已变化/);
  assert.equal((await request(wb, 'POST', route + '/create')).status, 'planning');
  release(sample); await tick();
  const ready = await request(wb, 'GET', route);
  assert.equal(ready.status, 'ready');
  assert.equal(ready.preview.plan[0].cwd, fs.realpathSync.native(cwd));
  assert.equal(ready.preview.plan[0].threadId, '');
  assert.equal(ready.preview.plan[0].permission, '');
  assert.deepEqual(ready.preview.files.slice(0,4), ['PLAN.md', 'group.json', 'COLLAB.md', 'log.jsonl']);
  assert.equal(wb.groups.length, 0); assert.deepEqual(fs.readdirSync(cwd), []);
  const restarted = new WorkbenchApi({ config: {} }, { configDir });
  assert.equal((await request(restarted, 'GET', route)).status, 'ready');
  let complete;
  restarted.importGroupSpec = (text, opts) => {
    creates++;
    assert.equal(opts.requirement, options.requirement); assert.equal(opts.planId, a.id);
    assert.equal(JSON.parse(text).members[0].permission, undefined);
    const group = restarted.createGroup({ name: '展览', members: [], creationPlanId: a.id });
    return new Promise(resolve => { complete = () => resolve({ group, created: [], failed: [], files: { dir: cwd, files: ready.preview.files } }); });
  };
  assert.equal((await request(restarted, 'POST', route + '/create')).status, 'creating');
  assert.equal((await request(restarted, 'POST', route + '/create')).status, 'creating');
  complete(); await tick();
  const done = await request(restarted, 'POST', route + '/create');
  assert.equal(done.status, 'created'); assert.equal(creates, 1);
  const after = new WorkbenchApi({ config: {} }, { configDir });
  assert.equal((await request(after, 'POST', route + '/create')).result.group.id, done.result.group.id);
  assert.equal((await request(after, 'POST', base, options)).id, a.id);
});

test('current device agent visibility is checked before generation, display, and creation', async t => {
  const { configDir, cwd } = fixture(t);
  const generated = { ...sample, members: sample.members.map(m => ({ ...m, agent: 'claude' })) };
  const wb = new WorkbenchApi({ config: {}, claude: {} }, { configDir, generateGroupPlan: async () => generated });
  const opts = { requestId: 'a', cwd, requirement: '给两个角色分工' };
  const base = '/workbench/group-plans';
  const a = await request(wb, 'POST', base, opts, false); await tick();
  assert.equal((await request(wb, 'GET', base + '/' + a.id, {}, false)).status, 'failed');
  const b = await request(wb, 'POST', base, { ...opts, requestId: 'b' }); await tick();
  assert.equal((await request(wb, 'GET', base + '/' + b.id)).status, 'ready');
  await assert.rejects(request(wb, 'GET', base + '/' + b.id, {}, false), /Claude/);
  await assert.rejects(request(wb, 'POST', base + '/' + b.id + '/create', {}, false), /Claude/);
  assert.equal(wb.groups.length, 0);
});

test('missing workspace, duplicate roles and broken routing order never create a team', async t => {
  const { configDir, cwd } = fixture(t);
  const wb = new WorkbenchApi({ config: {} }, { configDir });
  const base = '/workbench/group-plans', opts = { requestId: 'a', cwd, requirement: '协作检查' };
  await assert.rejects(request(wb, 'POST', base, { ...opts, cwd: path.join(cwd, 'missing') }), /目录/);
  assert.throws(() => wb.prepareGroupPlan({ ...sample, mode:'pipeline' }, cwd, ['codex']), /并行协作或主管派活/);
  assert.throws(() => wb.prepareGroupPlan({ ...sample, members: [sample.members[0], sample.members[0]] }, cwd, ['codex']), /重复/);
  assert.equal(wb.groups.length, 0);
});

test('interrupted member setup reopens the group and reports the files already prepared', async t => {
  const { configDir, cwd } = fixture(t);
  const wb = new WorkbenchApi({ config: {} }, { configDir, generateGroupPlan: async () => sample });
  const start = await request(wb, 'POST', '/workbench/group-plans', { requestId: 'interrupt', cwd, requirement: '准备展品清单' });
  await tick();
  const route = '/workbench/group-plans/' + start.id;
  wb.importGroupSpec = () => {
    const folder = '展品-test', dir = path.join(cwd, '.khlink', 'groups', folder);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'PLAN.md'), '项目计划');
    wb.createGroup({ name: '展品', members: [] }, { id: 'grp-test', root: cwd, folder, roles: [], planId: start.id });
    return new Promise(() => {});
  };
  assert.equal((await request(wb, 'POST', route + '/create')).status, 'creating');
  const after = new WorkbenchApi({ config: {} }, { configDir });
  const receipt = await request(after, 'POST', route + '/create');
  assert.equal(receipt.status, 'created');
  assert.equal(receipt.result.group.id, 'grp-test');
  assert.deepEqual(receipt.result.files.files, ['PLAN.md']);
  assert.match(receipt.result.failed[0].error, /重启/);
  assert.equal(after.groups.length, 1);
});

