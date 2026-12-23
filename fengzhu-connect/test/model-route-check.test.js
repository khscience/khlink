const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { PassThrough } = require('node:stream');
const {
  checkModelRoute, servedModelFromLine, verdictFor, routeNoticeFromNotification, routeNoticeFromRollout, routeNoticeText,
} = require('../src/model-route-check');
const { Connector, rolloutItem } = require('../src/connector');

const created = (model) => `2026-12-18T08:00:00Z TRACE tungstenite::protocol: Received message Text("{"type":"response.created","response":{"id":"r1","instructions":"say \\"model\\":\\"fake\\"","model":"${model}"}}")`;
const completed = (model) => `TRACE codex_api::sse::responses: SSE event: {"type":"response.completed","response":{"model":"${model}","usage":{}}}`;

test('the served model is read only from response events, never from quoted prompt text', () => {
  assert.deepEqual(servedModelFromLine(created('gpt-6.3-astra')), { event: 'created', model: 'gpt-6.3-astra' });
  assert.deepEqual(servedModelFromLine(completed('gpt-5.6-luna')), { event: 'completed', model: 'gpt-5.6-luna' });
  assert.equal(servedModelFromLine('TRACE "type":"response.output_text.delta","model":"x"'), null);
  assert.equal(servedModelFromLine('INFO nothing here'), null);
});

test('a dated snapshot is the same model; another model is a reroute', () => {
  assert.equal(verdictFor('gpt-6.3-astra', ['gpt-6.3-astra']), 'ok');
  assert.equal(verdictFor('gpt-6.3-astra', ['gpt-6.3-astra-2026-12-01']), 'ok');
  assert.equal(verdictFor('gpt-6.3-astra', ['gpt-6.3-astra', 'gpt-5.6-luna']), 'rerouted');
  assert.equal(verdictFor('gpt-6.3-astra', []), 'unknown');
  assert.equal(verdictFor('', ['gpt-6.3-astra']), 'unknown');
});

function fakeSpawn(lines, { code = 0, seen }) {
  return (bin, args, options) => {
    const child = new EventEmitter();
    child.stdin = new PassThrough();
    child.stderr = new PassThrough();
    let prompt = '';
    child.stdin.on('data', (chunk) => { prompt += chunk; });
    child.kill = () => {};
    Object.assign(seen, { bin, args, env: options.env, cwd: options.cwd });
    child.stdin.on('finish', () => {
      seen.prompt = prompt;
      for (const line of lines) child.stderr.write(line + '\n');
      child.stderr.end();
      setTimeout(() => child.emit('close', code), 20);
    });
    return child;
  };
}

test('a probe runs read-only Codex with trace logs and reports the served model', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kh-route-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const bin = path.join(dir, 'codex.exe'); fs.writeFileSync(bin, '');
  const seen = {};
  const result = await checkModelRoute({ codexBin: bin, model: 'gpt-6.3-astra', effort: 'low', codexHome: dir,
    spawnImpl: fakeSpawn([created('gpt-6.3-astra'), 'INFO turn done', completed('gpt-6.3-astra')], { seen }) });
  assert.equal(result.verdict, 'ok');
  assert.deepEqual(result.served, ['gpt-6.3-astra']);
  assert.deepEqual(result.events, { created: 1, completed: 1 });
  assert.match(seen.env.RUST_LOG, /tungstenite::protocol=trace/);
  assert.ok(seen.args.includes('--ephemeral') && seen.args.includes('read-only'));
  assert.ok(seen.args.includes('model="gpt-6.3-astra"') && seen.args.includes('model_reasoning_effort="low"'));
  assert.ok(seen.args.includes('features.shell_tool=false'));
  assert.match(seen.prompt, /pong/);
  assert.equal(fs.existsSync(seen.cwd), false, 'the scratch folder is removed');
});

test('a probe without a model compares against the configured model and flags a reroute', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kh-route-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const bin = path.join(dir, 'codex.exe'); fs.writeFileSync(bin, '');
  fs.writeFileSync(path.join(dir, 'config.toml'), 'model = "gpt-6.3-astra"\n[model_providers.x]\nmodel = "other"\n');
  const result = await checkModelRoute({ codexBin: bin, codexHome: dir,
    spawnImpl: fakeSpawn([created('gpt-5.6-luna'), completed('gpt-5.6-luna')], { seen: {} }) });
  assert.equal(result.requested, 'gpt-6.3-astra');
  assert.equal(result.verdict, 'rerouted');
  assert.equal(result.servedModel, 'gpt-5.6-luna');
});

test('a probe rejects unsafe model names and reports a login failure without its log', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kh-route-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const bin = path.join(dir, 'codex.exe'); fs.writeFileSync(bin, '');
  await assert.rejects(checkModelRoute({ codexBin: bin, model: 'x" && calc', codexHome: dir }), /模型名称不正确/);
  await assert.rejects(checkModelRoute({ codexBin: bin, model: 'gpt-6.3-astra', codexHome: dir,
    spawnImpl: fakeSpawn(['ERROR 401 Unauthorized token=secret'], { code: 1, seen: {} }) }),
  (error) => /请先在电脑上登录/.test(error.message) && !/secret/.test(error.message));
});

test('official reroute and safety-buffer notices read the same from the app-server and the rollout', () => {
  const live = routeNoticeFromNotification('model/rerouted', { fromModel: 'gpt-6.3-astra', toModel: 'gpt-5.6-sol', reason: 'highRiskCyberActivity' });
  const saved = routeNoticeFromRollout({ type: 'model_reroute', from_model: 'gpt-6.3-astra', to_model: 'gpt-5.6-sol', reason: 'high_risk_cyber_activity' });
  assert.deepEqual(saved, live);
  assert.equal(routeNoticeText(live), '本轮由 gpt-6.3-astra 改为 gpt-5.6-sol 回答（涉及高风险网络安全内容）');
  const buffer = routeNoticeFromRollout({ type: 'safety_buffering', model: 'gpt-6.3-astra', faster_model: 'gpt-5.6-luna', reasons: ['x'] });
  assert.match(routeNoticeText(buffer), /本轮改用 gpt-5\.6-luna 回答/);
  assert.equal(routeNoticeFromNotification('model/safetyBuffering/updated', { model: 'a', fasterModel: null }), null);
  assert.equal(routeNoticeFromNotification('model/rerouted', { fromModel: 'a', toModel: 'a' }), null);
  const item = rolloutItem({ type: 'event_msg', payload: { type: 'model_reroute', from_model: 'a', to_model: 'b', reason: 'highRiskCyberActivity' } });
  assert.equal(item.type, 'modelReroute');
  assert.match(item.text, /本轮由 a 改为 b 回答/);
});

function routeConnector(dir) {
  const connector = Object.create(Connector.prototype);
  connector.config = { configFile: path.join(dir, 'config.json') };
  connector.logs = []; connector.events = [];
  connector.log = (line) => connector.logs.push(String(line));
  connector.emit = (kind, threadId, value) => connector.events.push({ kind, threadId, value });
  return connector;
}

test('a live reroute notice is kept per conversation, deduplicated and pushed to clients', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kh-route-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const connector = routeConnector(dir);
  const params = { threadId: 't1', turnId: 'u1', fromModel: 'gpt-6.3-astra', toModel: 'gpt-5.6-sol', reason: 'highRiskCyberActivity' };
  connector.onCodexNotification({ method: 'model/rerouted', params });
  connector.noteCodexModelRoute('t1', 'model/rerouted', params);
  assert.equal(connector.events.filter((e) => e.kind === 'codex.model.route').length, 1);
  const reloaded = routeConnector(dir);
  const read = reloaded.readCodexModelRoute({ threadId: 't1' });
  assert.equal(read.notices.length, 1);
  assert.equal(read.notices[0].toModel, 'gpt-5.6-sol');
  assert.equal(reloaded.readCodexModelRoute({ threadId: 't2' }).notices.length, 0);
});

test('a second tap within the cooldown shows the last result instead of spending quota again', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kh-route-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const connector = routeConnector(dir);
  let runs = 0;
  connector.codexRouteProbe = async ({ model, effort }) => { runs += 1; await new Promise((r) => setTimeout(r, 30));
    return { requested: model, effort: effort || null, served: [model], events: { created: 1, completed: 1 }, verdict: 'ok', servedModel: model, checkedAt: Date.now(), durationMs: 30 }; };
  const [a, b] = await Promise.all([connector.checkCodexModelRoute({ model: 'gpt-6.3-astra' }), connector.checkCodexModelRoute({ model: 'gpt-6.3-astra' })]);
  assert.equal(runs, 1); assert.equal(a, b);
  const again = await connector.checkCodexModelRoute({ model: 'gpt-6.3-astra' });
  assert.equal(runs, 1); assert.equal(again.cached, true);
  await assert.rejects(connector.checkCodexModelRoute({ model: 'gpt-6.2-sol' }), /秒后再试/);
  connector.codexRouteCooldownMs = 0;
  await connector.checkCodexModelRoute({ model: 'gpt-6.2-sol' });
  assert.equal(runs, 2);
  assert.equal(connector.readCodexModelRoute({}).lastCheck.requested, 'gpt-6.2-sol');
  assert.ok(connector.events.some((e) => e.kind === 'codex.route.check'));
});
