'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { writeFileAtomic } = require('./atomic-file');
const { generateGroupPlan } = require('./group-planner');

const ACTIVE = new Set(['planning', 'creating']);
const ONE_DAY = 24 * 60 * 60 * 1000;

// Creation is a separate, explicitly confirmed operation. Its receipt lives
// next to the groups, so losing the HTTP reply never starts the members twice.
class GroupPlans {
  constructor(api, { generate = generateGroupPlan } = {}) {
    this.api = api;
    this.generate = generate;
    this.jobs = new Map();
    this.file = api.configDir && path.join(api.configDir, 'workbench-group-plans.json');
    if (!this.file || !fs.existsSync(this.file)) return;
    let saved;
    try { saved = JSON.parse(fs.readFileSync(this.file, 'utf8')); }
    catch { return; } // A bad draft receipt must not take down the rest of the connector.
    for (const job of Array.isArray(saved?.jobs) ? saved.jobs : []) {
      if (!job?.id || !job.requestId || Date.now() - job.updatedAt > ONE_DAY) continue;
      if (job.result?.groupId) {
        job.result.group = api.groups.find(g => g.id === job.result.groupId);
        if (!job.result.group) { delete job.result; Object.assign(job, {status: 'failed', error: '这个协作群已删除'}); }
      }
      if (job.status === 'creating') this.finishFailed(job, '连接器在建群期间重启，请核对成员及初始化文件');
      if (job.status === 'planning') this.finishFailed(job, '连接器在生成方案时重启，请重新生成');
      this.jobs.set(job.id, job);
    }
  }

  save(job) {
    job.updatedAt = Date.now();
    if (this.file) {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      const jobs = [...this.jobs.values()].map(j => {
        if (!j.result?.group) return j;
        const { group, ...receipt } = j.result;
        return { ...j, result: { ...receipt, groupId: group.id } };
      });
      writeFileAtomic(this.file, JSON.stringify({ jobs }), { mode: 0o600 });
    }
  }

  result(job, claudeEnabled) {
    if (!claudeEnabled && (job.preview?.plan?.some(m => m.agent === 'claude') || job.result?.group?.members?.some(m => m.backend === 'claude'))) {
      throw new Error('要查看或创建包含 Claude Code 的群，请先开启 Claude Code');
    }
    const { id, status, cwd, preview, result, error } = job;
    return { id, status, cwd, ...(preview && { preview }), ...(result && { result }), ...(error && { error }) };
  }

  start(body, claudeEnabled) {
    const requirement = typeof body.requirement === 'string' ? body.requirement.trim() : '';
    const requestedPath = typeof body.cwd === 'string' ? body.cwd.trim() : '';
    const requestId = String(body.requestId || '');
    if (!requirement || requirement.length > 6000) throw new Error('请用 1 至 6000 个字符描述协作需求');
    if (!/^[\w.-]{1,64}$/.test(requestId)) throw new Error('缺少有效的建群请求编号，请重新打开表单');
    if (!requestedPath || !path.isAbsolute(requestedPath)) throw new Error('请选择电脑上的项目目录');
    let cwd;
    try { cwd = fs.realpathSync.native(requestedPath); }
    catch { throw new Error('电脑上找不到选定的项目目录'); }
    if (!fs.statSync(cwd).isDirectory()) throw new Error('请选择一个有效的项目目录');
    for (const [id, job] of this.jobs) {
      if (!ACTIVE.has(job.status) && Date.now() - job.updatedAt > ONE_DAY) this.jobs.delete(id);
    }
    const previous = [...this.jobs.values()].find(j => j.requestId === requestId);
    if (previous) {
      if (previous.cwd !== cwd || previous.requirement !== requirement) throw new Error('本次需求已变化，请重新生成方案');
      return this.result(previous, claudeEnabled);
    }
    if ([...this.jobs.values()].filter(j => ACTIVE.has(j.status)).length >= 3) throw new Error('已有三个建群任务在进行，请稍后再试');
    if (this.jobs.size >= 64) {
      const oldest = [...this.jobs.values()].filter(j => !ACTIVE.has(j.status)).sort((a,b) => a.updatedAt - b.updatedAt)[0];
      this.jobs.delete(oldest.id);
    }
    const agents = this.api.availableBackends().filter(b => b.installed && (claudeEnabled || b.id !== 'claude')).map(b => b.id);
    if (!agents.length) throw new Error('电脑上还没有可用于协作的智能体');
    const job = { id: randomUUID(), requestId, cwd, requirement, status: 'planning' };
    this.jobs.set(job.id, job);
    try { this.save(job); } catch (error) { this.jobs.delete(job.id); throw error; }
    this.plan(job, agents);
    return this.result(job, claudeEnabled);
  }

  async plan(job, agents) {
    try {
      const generated = await this.generate({ requirement: job.requirement, agents, codexBin: this.api.connector?.config?.codexBin });
      const { definition, preview } = this.api.prepareGroupPlan(generated, job.cwd, agents);
      Object.assign(job, { definition, preview, status: 'ready' });
    } catch (error) {
      this.finishFailed(job, error.message || String(error));
    }
    this.saveReceipt(job);
  }

  get(id) {
    const job = this.jobs.get(id);
    if (!job) throw new Error('方案已过期或不存在，请先核对协作群列表，再重新生成');
    return job;
  }

  confirm(id, claudeEnabled) {
    const job = this.get(id);
    const current = this.result(job, claudeEnabled);
    if (job.status !== 'ready') return current;
    const usable = this.api.availableBackends().filter(b => b.installed).map(b => b.id);
    if (job.preview.plan.some(m => !usable.includes(m.agent))) throw new Error('有成员的智能体已不可用，请重新生成方案');
    job.status = 'creating';
    try { this.save(job); } catch (error) { job.status = 'ready'; throw error; }
    this.create(job);
    return this.result(job, claudeEnabled);
  }

  async create(job) {
    try {
      job.result = await this.api.importGroupSpec(JSON.stringify(job.definition), {
        workspace: job.cwd, requirement: job.requirement, planId: job.id,
      });
      job.status = 'created';
    } catch (error) {
      this.finishFailed(job, error.message || String(error));
    }
    this.saveReceipt(job);
  }

  finishFailed(job, error) {
    const group = this.api.groups.find(g => g.creationPlanId === job.id);
    if (group) {
      job.status = 'created';
      job.result = { group, created: [], failed: [{ role: '建群', error }] };
      if (group.docRoot && group.docFolder && job.preview?.files) {
        const dir = path.join(group.docRoot, '.khlink', 'groups', group.docFolder);
        job.result.files = { dir, files: job.preview.files.filter(name => fs.existsSync(path.join(dir, name))) };
      }
    } else Object.assign(job, { status: 'failed', error });
  }

  saveReceipt(job) {
    try { this.save(job); } catch (error) { this.api.connector?.log?.(error); }
  }
}

module.exports = { GroupPlans };

