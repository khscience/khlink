const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { ready, encryptJson } = require('../src/crypto');
const { DirectHistory } = require('../src/direct-history');
const { searchConversations, stopSearch, findText } = require('../src/conversation-search');

test('literal matching, exact count and latest excerpt', () => {
  const hit = findText([{ text: 'a.b[2]', order: 1 }, { text: 'AaBb[2]', order: 4 },
    { text: '前'.repeat(95) + 'A.B[2]' + '后'.repeat(200), order: 2, user: true }], 'a.b[2]');
  assert.equal(hit.count, 2);
  assert.equal(hit.user, true);
  assert.ok(hit.snippet.startsWith('…') && hit.snippet.includes('A.B[2]') && hit.snippet.endsWith('…'));
});
test('account local sealed history: archives, old pages, backend separation, cache refresh and partials', async t => {
  await ready();
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'khlink-history-search-'));
  const key = require('node:crypto').randomBytes(32).toString('base64');
  const connector = { config: { accountKey:key, deviceId:'test' } };
  const history = connector.directHistory = new DirectHistory(root, connector.config);
  t.after(async () => { stopSearch(history); await history.flush(); fs.rmSync(root,{recursive:true,force:true}); });
  const ids = ['one','two','three','missing'];
  const search = (query, backend = 'codex') => searchConversations(connector, { ids, query, backend },'phone');
  const put = (tid, data) => history.put('/api/v2/history/threads/'+tid+'/items', { items:data.map(([order, type, text]) => ({
    order, id:String(order), ...encryptJson(key,'history.item',tid,String(order),{ type, text })
  })) });
  for (const id of ids.slice(0,3)) {
    await history.put('/api/v2/history/threads',{ id, ...encryptJson(key,'history.thread',id,id,{ backend:id === 'two' ? 'claude' : 'codex', archived:true }) });
  }
  await put('one',[[0,'userMessage','能看看蓝湖吗'],[1,'commandExecution','蓝湖'],[2,'agentMessage','<environment_context>蓝湖</environment_context>'],
    ...Array.from({length:503},(_,i)=>[i+3,'agentMessage','其他'.repeat(100)]),[506,'agentMessage','x'.repeat(300000)+'还有蓝湖']]);
  await put('two',[[1,'agentMessage','蓝湖']]);
  let r = await search('蓝湖');
  assert.deepEqual(r.hits.map(h=>[h.id,h.count,h.user]),[['one',2,false]]);
  assert.deepEqual(r.missing.sort(),['missing','three']);
  const index = path.join(root, 'search-v1', path.basename(history.itemFile('one')));
  assert.ok(!fs.readFileSync(index, 'utf8').includes('蓝湖'));
  stopSearch(history);
  assert.equal((await search('蓝湖')).hits[0].count, 2);
  stopSearch(history);
  fs.writeFileSync(index, '{incomplete');
  assert.equal((await search('蓝湖')).hits[0].count, 2);
  assert.equal((await search('蓝湖','claude')).hits[0].id,'two');
  assert.equal((await search('新内容')).hits.length,0);
  await put('one',[[507,'agentMessage','新内容']]);
  assert.equal((await search('新内容')).hits[0].count,1);
  await assert.rejects(search('  '));
  await assert.rejects(search('x'.repeat(129)));
  await assert.rejects(searchConversations(connector,{backend:'codex',query:'a',ids:Array(33).fill('one')},'phone'));
  const old = search('x');
  const fresh = search('蓝湖');
  await assert.rejects(old);
  assert.equal((await fresh).hits.length,1);
  // A deleted history can't be searched via a stale warm or sealed cache.
  fs.unlinkSync(history.itemFile('one'));
  assert.equal((await search('蓝湖')).hits.length, 0);
});
