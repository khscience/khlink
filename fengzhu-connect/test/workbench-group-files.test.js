'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { WorkbenchApi } = require('../src/workbench-api');

function fixture(t) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'kh-group-files-'));
  t.after(() => fs.rmSync(base, {recursive: true, force: true}));
  const workspace = path.join(base, 'repo', 'selected-project');
  fs.mkdirSync(path.join(base, 'repo', '.git'), {recursive: true});
  fs.mkdirSync(workspace);
  const wb = new WorkbenchApi({}, {configDir: path.join(base, 'config')});
  wb.readLocalThreads = async () => []; // newly started conversations have not synced yet
  const roles = ['UI/实现', 'UI:实现', 'CON'];
  const spec = JSON.stringify({name: '工具开发', mode: 'pipeline', cwd: workspace, goal: '交付一个可运行的工具',
    brief: '所有实现都要经过验收', pipeline: roles, members: roles.map((role, i) => ({
      role, agent: 'codex', task: `任务 ${i + 1}`, scope: `part${i + 1}/`, note: `职责 ${i + 1}`,
    }))});
  const options = {workspace, requirement: '把这项工作分为三棒，并为每位成员准备交接说明。', planId: 'plan-fixture'};
  return {wb, base, workspace, spec, roles, options};
}

test('confirmed AI plan creates the entire initial file set before starting agents and binds their sessions', async t => {
  const {wb, workspace, base, spec, options, roles} = fixture(t);
  fs.writeFileSync(path.join(workspace, 'PLAN.md'), '原有项目文件');
  let count = 0;
  wb.dispatchCommand = async ({action, args}) => {
    assert.equal(action, 'thread.newWithTurn');
    const group = wb.groups[0];
    const dir = path.join(workspace, '.khlink', 'groups', group.docFolder);
    assert.equal(args.cwd, workspace);
    assert.ok(args.text.startsWith(`任务 ${count + 1}`));
    assert.ok(args.text.includes(path.join(dir, 'PLAN.md')));
    assert.ok(args.text.includes(path.join(dir, group.setupRoles[count].file)));
    assert.equal(group.creationPlanId, options.planId);
    assert.match(fs.readFileSync(wb.groupsFile, 'utf8'), /plan-fixture/);
    assert.match(fs.readFileSync(path.join(dir, 'PLAN.md'), 'utf8'), /分为三棒/);
    assert.equal(fs.readdirSync(path.join(dir, 'members')).length, 3);
    assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'group.json'), 'utf8')).members.length, 3);
    assert.ok(fs.statSync(path.join(dir, 'COLLAB.md')).isFile());
    assert.ok(fs.statSync(path.join(dir, 'log.jsonl')).isFile());
    return {result: {threadId: `new-${++count}`}};
  };
  const {group, files, created, failed} = await wb.importGroupSpec(spec, options);
  assert.deepEqual(failed, []);
  assert.equal(created.length, 3);
  assert.deepEqual(group.pipelineOrder, ['new-1','new-2','new-3']);
  assert.deepEqual(files.files, ['PLAN.md','group.json','COLLAB.md','log.jsonl','members/01-UI-实现.md','members/02-UI-实现.md','members/03-CON.md']);
  assert.ok(!fs.existsSync(path.join(base, 'repo', '.khlink')), 'use the selected subproject');
  assert.equal(fs.readFileSync(path.join(workspace, 'PLAN.md'), 'utf8'), '原有项目文件');
  const exported = JSON.parse(fs.readFileSync(path.join(files.dir, 'group.json'), 'utf8'));
  assert.equal(exported.cwd, fs.realpathSync(workspace));
  assert.deepEqual(exported.members.map(m => m.threadId), group.pipelineOrder);
  assert.deepEqual(exported.pipeline, roles);
  const note = path.join(files.dir, files.files[4]);
  fs.appendFileSync(note, '\n已经完成第一棒\n');
  group.name = '群改名';
  group.members[0].role = '角色改名';
  await wb.writeCollabDoc(group);
  assert.match(fs.readFileSync(path.join(files.dir, 'COLLAB.md'), 'utf8'), /已经完成第一棒/);
  assert.match(fs.readFileSync(note, 'utf8'), /职责 1/);
});

test('AI group keeps successful members, failed role brief and a usable group when one backend fails', async t => {
  const {wb, workspace, spec, options} = fixture(t);
  let i = 0;
  wb.dispatchCommand = async () => {
    i += 1;
    if (i === 2) throw new Error('模拟后端离线');
    return {result: {threadId: `id-${i}`}};
  };
  const {group, files, failed} = await wb.importGroupSpec(spec, options);
  assert.equal(group.members.length, 2);
  assert.deepEqual(failed, [{role: 'UI:实现', error: '模拟后端离线'}]);
  assert.equal(fs.readdirSync(path.join(workspace, '.khlink', 'groups')).length, 1);
  assert.match(fs.readFileSync(path.join(files.dir, 'members/02-UI-实现.md'), 'utf8'), /任务 2/);
  assert.deepEqual(wb.loadGroups()[0].members.map(m => m.threadId), ['id-1', 'id-3']);
});

test('an occupied or linked project folder prevents AI creation before any agent call', async t => {
  const {wb, workspace, base, spec, options} = fixture(t);
  let calls = 0;
  wb.dispatchCommand = async () => { calls++; };
  const khlink = path.join(workspace, '.khlink');
  fs.writeFileSync(khlink, 'project data');
  await assert.rejects(wb.importGroupSpec(spec, options), /文件或链接占用/);
  assert.equal(fs.readFileSync(khlink, 'utf8'), 'project data');
  fs.unlinkSync(khlink);
  const outside = path.join(base, 'outside');
  fs.mkdirSync(outside);
  fs.symlinkSync(outside, khlink, 'junction');
  await assert.rejects(wb.importGroupSpec(spec, options), /文件或链接占用/);
  assert.deepEqual(fs.readdirSync(outside), []);
  assert.deepEqual(wb.groups, []);
  assert.equal(calls, 0);
});
