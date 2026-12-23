'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
// Fixtures go to KHLINK_TEST_DIR or the system temp folder, by its long name:
// the code under test resolves 8.3 short names.
const FIXTURES = fs.realpathSync.native(process.env.KHLINK_TEST_DIR || require('node:os').tmpdir());
const {readUsage,metadata,fields}=require('./usage-cache.cjs');
const epoch=11644473600000,now=Date.now();
function info(time,original=time){const b=Buffer.alloc(36);b.writeUInt32LE(300,0);b.writeUInt32LE(0x80000003,4);b.writeUInt32LE(4,8);for(const [offset,at]of[[12,time-50],[20,time],[28,original]])b.writeBigInt64LE(BigInt(Math.floor((at+epoch)*1000)),offset);return b;}
function fixture(body,at=now){const dir=fs.mkdtempSync(path.join(FIXTURES, 'cache-'));const index=Buffer.alloc(372);index.writeUInt32LE(0xc103cac3);index.writeUInt32LE(0x30000,4);index.writeUInt32LE(0xa0000000,368);fs.writeFileSync(path.join(dir,'index'),index);
 const data=Buffer.alloc(8448),e=data.subarray(8192),url='https://claude.ai/api/organizations/expected-org/usage',raw=Buffer.from(JSON.stringify(body));e.writeUInt32LE(0x90010000,8);e.writeUInt32LE(url.length,32);e.writeUInt32LE(raw.length,44);e.writeUInt32LE(0x80000002,56);e.writeUInt32LE(0x80000001,60);e.write(url,96);fs.writeFileSync(path.join(dir,'data_0'),data);fs.writeFileSync(path.join(dir,'data_1'),Buffer.alloc(8228));fs.writeFileSync(path.join(dir,'f_000001'),raw);fs.writeFileSync(path.join(dir,'f_000002'),Buffer.concat([info(at),Buffer.from('DO-NOT-READ-HTTP-HEADERS')]));return dir;}
test('response metadata reads stop strictly before HTTP headers',()=>{let max=0;const b=info(now,now-60000);const at=metadata((addr,size)=>{max=Math.max(max,size);assert.ok(size<=36);return b.subarray(0,size);},1);assert.equal(at,now-60000);assert.equal(max,36);});
test('official cache uses exact organization and preserves original response time',()=>{const dir=fixture({five_hour:{utilization:68,resets_at:'2026-10-15T05:00:00Z'},seven_day:{utilization:4,resets_at:'2026-10-19T10:00:00Z'},ignored:'must-not-escape'});const hint=path.join(dir,'hint.json');const r=readUsage(dir,'expected-org',hint,now);assert.equal(r.observedAt,now);assert.equal(r.rate_limits.five_hour.used_percentage,68);assert.equal(r.ignored,undefined);assert.equal(readUsage(dir,'wrong-org',hint,now),null);assert.ok(fs.existsSync(hint));assert.deepEqual(Object.keys(JSON.parse(fs.readFileSync(hint))),['version','address']);});
test('dirty, truncated, oversized and unsupported cache records fail closed',()=>{const dir=fixture({five_hour:{utilization:2}}),rank=path.join(dir,'data_1'),data=fs.readFileSync(rank);data.writeUInt32LE(1,8192+28);fs.writeFileSync(rank,data);assert.equal(readUsage(dir,'expected-org',null,now),null);const b=info(now);b.writeUInt32LE(0x80001003,4);assert.throws(()=>metadata((_,n)=>b.subarray(0,n),1));assert.equal(fields({five_hour:{utilization:101}},now),null);assert.equal(fields({five_hour:{utilization:null}},now),null);});
test('old cached data remains old and does not turn into a fresh zero',()=>{const dir=fixture({five_hour:{utilization:0,resets_at:null}},now-3600000);const r=readUsage(dir,'expected-org',null,now);assert.equal(r.observedAt,now-3600000);assert.equal(r.rate_limits.five_hour.used_percentage,0);assert.equal(r.rate_limits.five_hour.resets_at,null);});
test('sample merge only enriches the exact near-simultaneous response',()=>{const {selectUsage}=require('./usage.cjs');const response={observedAt:now,fiveHour:{remaining:32,resetsAt:now+10000},sevenDay:{remaining:96,resetsAt:now+20000}},history={observedAt:now+70,fiveHour:{remaining:32},sevenDay:{remaining:96}};assert.equal(selectUsage(history,null,response),response);assert.equal(selectUsage({...history,observedAt:now+6000},null,response).observedAt,now+6000);assert.equal(selectUsage({...history,fiveHour:{remaining:31}},null,response).fiveHour.remaining,31);});

test('ordinary Desktop reads the matching cache, handles replacement, and drops it for an unconfirmed organization', t => {
  const { ClaudeDesktopStore } = require('../../fengzhu-connect/src/backends/claude-desktop');
  const root = fs.mkdtempSync(path.join(FIXTURES, 'ordinary-quota-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const dir = path.join(root, 'Cache', 'Cache_Data');
  fs.mkdirSync(path.dirname(dir));
  fs.renameSync(fixture({ five_hour: { utilization: 5 }, seven_day: { utilization: 81 } }), dir);
  const org = 'expected-org', session = path.join(root, 'claude-code-sessions', 'account', org);
  fs.mkdirSync(session, { recursive: true });
  fs.writeFileSync(path.join(session, 'session.json'), '{}');
  const history = path.join(root, 'plan-usage-history.json');
  const record = id => ({ org: id, t: now - 3600_000, u: { fh: 12, sd: 61 } });
  fs.writeFileSync(history, JSON.stringify({ samples: [record(org)] }));
  const store = new ClaudeDesktopStore({ root, profileRegistryRoot: root });
  store.latestUsageSample(now);
  let response = store.latestCachedResponse(now);
  assert.equal(response.fiveHour.used, 0.05);
  assert.equal(response.sevenDay.at, now);
  const updated = now + 7000;
  // Replace only the short window in the same cache entry.
  const raw = Buffer.from(JSON.stringify({ five_hour: { utilization: 8 } }));
  fs.writeFileSync(path.join(dir, 'f_000001'), raw);
  const entry = fs.readFileSync(path.join(dir, 'data_0'));
  entry.writeUInt32LE(raw.length, 8192 + 44);
  fs.writeFileSync(path.join(dir, 'data_0'), entry);
  fs.writeFileSync(path.join(dir, 'f_000002'), info(updated));
  response = store.latestCachedResponse(updated);
  assert.equal(response.fiveHour.used, 0.08);
  assert.equal(response.sevenDay.at, now);
  fs.writeFileSync(history, JSON.stringify({ samples: [record(org), { ...record('other-org'), t: updated }] }));
  store.latestUsageSample(updated);
  assert.equal(store.latestCachedResponse(updated, org), null);
  fs.rmSync(history);
  store.latestUsageSample(updated);
  assert.equal(store.latestCachedResponse(updated, 'unrelated-cli'), null);
  assert.equal(store.latestCachedResponse(updated, org).fiveHour.at, updated);
});
