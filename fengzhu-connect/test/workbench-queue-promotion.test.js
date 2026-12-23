'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { Connector } = require('../src/connector');
const { FollowupStore } = require('../src/followup-store');

// Hold the host probe open just as a desktop-owned member enters its local queue.
function fixture() {
  const c = Object.create(Connector.prototype);
  c.followups = Object.create(FollowupStore.prototype);
  c.followups.items = [];
  c.followups.save = () => true;
  c.threadOwner = () => ({owner:'desktop'});
  c.isBridgeOwnedThread = () => false;
  let resume;
  const probe = new Promise(resolve => { resume = resolve; });
  c.confirmCodexHostThread = () => probe;
  c.followupBlocking = () => true;
  c.emit = () => {};
  c.reconcileCodexProtocolFollowups = c.retryPendingDesktopSettings = async () => {};
  const writes = [], steers = [];
  c.codex = {request:async(method, params) => {
    assert.equal(method,'thread/queue/add');
    writes.push([params.threadId, params.clientUserMessageId]);
    return {queuedSubmission:{id:'host-'+params.clientUserMessageId}};
  }};
  c.desktopAdapter = {steer:async item => {
    steers.push([item.threadId,item.id]);
    return {code:'steer_accepted'};
  }};
  const seed = (id, threadId='target') => c.followups.add({id,requestId:id,threadId,
    mode:'queue',state:'pending',text:id,createdAt:c.followups.items.length+1,attachments:[]});
  return {c,seed,resume,writes,steers};
}

test('a group queue click during the host probe steers the original row once, even on a repeat tap', async () => {
  const {c,seed,resume,writes,steers} = fixture();
  const row = seed('first');
  const pending = c.dispatchFollowup({...row});
  const clicks = await Promise.all([c.steerFollowup(row.id,'mobile','target'), c.steerFollowup(row.id,'desktop','target')]);
  assert.ok(clicks.every(value => value.scheduled && !value.accepted));
  resume();
  await pending;
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(writes,[['target','first']]);
  assert.deepEqual(steers,writes);
  assert.equal(c.followups.get('first').state,'started');
  assert.equal((await c.steerFollowup('first','mobile','target')).alreadyStarted,true);
});

test('batch promotion is ordered, thread-scoped, and a missing row has no delivery side effects', async () => {
  const {c,seed,resume,writes,steers} = fixture();
  seed('one');seed('two');seed('other','elsewhere').nextRetryAt=Date.now()+60000;
  const result=await c.steerAllFollowups('target',['two','missing','one','two','other'],'mobile');
  assert.equal(result.scheduledCount,2);assert.equal(result.missingCount,1);
  assert.equal(c.followups.get('other').steerRequested,undefined);
  resume();await c.retryFollowups();
  assert.deepEqual(writes,[['target','one'],['target','two']]);
  assert.deepEqual(steers,writes);
  assert.equal((await c.steerFollowup('missing','mobile','target')).missing,true);
});

test('Antigravity keeps a workbench row in position if its window is still busy', async () => {
  const c=Object.create(Connector.prototype);
  const entry={id:'one',text:'check',_workbench:true,createdAt:1}, next={id:'two',text:'next',createdAt:2};
  const meta={queue:[entry,next],deliveries:[],running:true};
  c.saveAntigravityThreads=()=>{};
  c.emit=()=>{};
  c.readAntigravitySendState=()=>({lastIdx:0});
  c.runAntigravitySend=async()=>({ok:false,reason:'send_unavailable'});
  const r=await c.steerAntigravityQueuedItem('ag',meta,'one');
  assert.ok(r.deferred && r.queued && !r.accepted);
  assert.deepEqual(meta.queue.map(q=>q.id),['one','two']);
  assert.ok((await c.steerAntigravityQueuedItem('ag',meta,'already-gone')).missing);
});
