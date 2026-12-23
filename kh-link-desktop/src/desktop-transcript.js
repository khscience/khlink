// Desktop-only annotations for the conversation rows already supplied by the connector.
// Native lookups are optional. They must never delay the first paint or change the stored history.
(() => {
  'use strict';
  const period = 30 * 60_000;
  const uuid = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;
  const pages = new Map();
  const pending = new Set();
  let reading = 0;
  let repaint = 0;
  let changed;

  function pump() {
    while (reading < 2 && pending.size) {
      const page = pending.values().next().value;
      pending.delete(page);
      if (pages.get(page.key) !== page) continue;
      reading++;
      const version = page.revision;
      page.loading = true;
      const { threadId, fromMs } = page;
      Promise.resolve().then(() => window.__TAURI__.core.invoke('codex_transcript_meta', { threadId, fromMs, toMs: fromMs + period - 1 }))
        .then(data => {
          if (pages.get(page.key) !== page || !Array.isArray(data?.events) || !Array.isArray(data.turns)) return;
          const refreshed = JSON.stringify(data);
          if (page.signature === refreshed) return;
          page.signature = refreshed;
          page.data = {...data, fromMs};
          if (!repaint && (data.events.length || data.turns.length || page.painted)) {
            repaint = requestAnimationFrame(() => { repaint = 0; changed?.(); });
          }
          page.painted = true;
        }).catch(() => {}).finally(() => {
          reading--;
          page.loading = false;
          if (page.revision !== version) pending.add(page);
          pump();
        });
    }
  }

  function metadata(threadId, records, busy) {
    const buckets = new Map();
    for (const row of records) {
      if (!Number.isSafeInteger(row.at) || row.at <= 0) continue;
      if (!['agentMessage', 'mcpToolCall', 'collabAgentToolCall'].includes(row.type)) continue;
      const from = Math.floor(row.at / period) * period;
      buckets.set(from, Math.max(buckets.get(from) || 0, row.at));
    }
    const snapshots = [];
    const last = Math.max(0, ...buckets.values());
    for (const [fromMs, latest] of buckets) {
      const key = threadId + '/' + fromMs;
      let page = pages.get(key);
      if (!page) {
        page = { key, threadId, fromMs, latest, busy, revision: 0 };
        pending.add(page);
      } else {
        pages.delete(key);
        // Older pages are immutable. Recheck the active tail when new items arrive
        // or the turn settles, even when its final message was already on screen.
        if (latest > page.latest || (busy !== page.busy && latest === last)) {
          page.latest = Math.max(page.latest, latest);
          page.busy = busy;
          page.revision++;
          if (!page.loading) pending.add(page);
        }
      }
      pages.set(key, page);
      if (page.data) snapshots.push(page.data);
    }
    // Retain recently seen pages across views. Never evict pages during the same paint.
    return snapshots;
  }

  function project(rows, thread, onChange, members) {
    if (!rows.length || !window.__TAURI__?.core?.invoke) return rows;
    changed = onChange;
    const groups = new Map();
    const insertions = new Map(), replacements = new Map();
    for (const [index, row] of rows.entries()) {
      const id = thread?.id || row.threadId;
      if ((thread?.backend || row.backend) !== 'codex' || !uuid.test(id)) continue;
      const type = thread ? row.type : row.item?.type || ({user:'userMessage', agent:'agentMessage'})[row.kind];
      if (!type) continue;
      if (!groups.has(id)) groups.set(id, []);
      groups.get(id).push({index, row, type, at:thread ? row.createdAt : row.at});
    }
    for (const [threadId, records] of groups) {
      const fragments = metadata(threadId, records, thread?.status || members?.find(m => m.threadId === threadId)?.status);
      if (!fragments.length) continue;
      const completePages = new Set(fragments.filter(page => !page.partial && !page.truncated).map(page => page.fromMs));
      const turns = new Map(), events = new Map(), lifecycle = new Map();
      for (const page of fragments) {
        for (const turn of page.turns) turns.set(turn.turnId || turn.startedAt, turn);
        for (const event of page.events) {
          if (event.type === 'subAgentActivity') {
            lifecycle.set(event.id || event.at + '/' + event.collaboration?.members?.[0]?.id, event);
          } else events.set(event.type + '/' + event.at, event);
        }
      }
      for (const record of records) {
        const event = events.get(record.type + '/' + record.at);
        if (!event) continue;
        const item = { ...(thread ? record.row : record.row.item) };
        if (event.progressLabel) item.progressLabel = event.progressLabel;
        if (event.collaboration) item.collaboration = event.collaboration;
        replacements.set(record.index, thread ? item : {...record.row, item});
      }
      const insert = (record, item) => {
        const list = insertions.get(record.index) || [];
        list.push(thread ? item : {...record.row, id:threadId + ':' + item.id,
          kind:item.type === 'turnTiming' ? 'turnTiming' : 'activity', at:item.createdAt, item, text:''});
        insertions.set(record.index, list);
      };
      for (const turn of turns.values()) {
        const inTurn = records.filter(r => r.at >= turn.startedAt && r.at <= turn.completedAt + 999);
        const replies = inTurn.filter(r => r.type === 'agentMessage');
        let final = replies.find(r => turn.finalMessageId && (r.row.id === turn.finalMessageId || r.row.id === threadId + ':' + turn.finalMessageId));
        if (!final && turn.finalMessageAt) {
          // Codex writes the typed completion and its response item separately.
          // Old bridges used the latter timestamp and sometimes a generated ID.
          const candidates = replies.filter(r => Math.abs(r.at - turn.finalMessageAt) <= 350 &&
            !(turn.finalMessageId && /(?:^|:)msg_[\da-f]+$/i.test(r.row.id)));
          if (candidates.length === 1) final = candidates[0];
        }
        if (!final) continue;
        const first = inTurn.find(r => r.type !== 'userMessage' && r.index <= final.index);
        if (!first) continue;
        insert(first, {id:'timing:' + (turn.turnId || turn.startedAt), type:'turnTiming', createdAt:first.at, turn});
        // A partially loaded turn can show its known duration. Only report the
        // team's final state after all intervals for this turn have been read.
        const startPage = Math.floor(turn.startedAt / period) * period;
        const endPage = Math.floor(turn.completedAt / period) * period;
        let hasWholeTurn = records[0].at <= turn.startedAt + 999 && endPage - startPage <= completePages.size * period;
        for (let p = startPage; hasWholeTurn && p <= endPage; p += period) hasWholeTurn = completePages.has(p);
        if (!hasWholeTurn) continue;
        const members = new Map();
        const signals = [...lifecycle.values()].filter(e => (e.turnId ? e.turnId === turn.turnId :
          e.at >= turn.startedAt && e.at <= turn.completedAt + 999) && e.at >= records[0].at && e.at <= final.at)
          .sort((a,b) => a.at - b.at);
        for (const signal of signals) {
          for (const member of signal.collaboration?.members || []) if (member.id) members.set(member.id, member);
        }
        if (members.size) {
          const anchor = inTurn.find(r => r.at >= signals[0].at && r.index <= final.index);
          if (anchor) {
            // Generic polling is part of the same collaboration. Keep its count
            // in that disclosure instead of printing an extra wait on every poll.
            const waits = inTurn.filter(r => r.type === 'collabAgentToolCall' &&
              !events.get(r.type + '/' + r.at)?.collaboration?.members?.length &&
              /^协作[：:]\s*wait(?:_agents?)?$/i.test((thread ? r.row : r.row.item)?.text || ''));
            for (const wait of waits) replacements.set(wait.index, null);
            insert(anchor, {id:'members:' + (turn.turnId || turn.startedAt), type:'collabAgentToolCall',
              createdAt:signals[0].at, text:waits.length ? '等待成员结果 ' + waits.length + ' 次' : '',
              collaboration:{action:'members', members:[...members.values()]}});
          }
        }
      }
    }
    pump();
    if (!insertions.size && !replacements.size) return rows;
    const out = [];
    for (const [i,row] of rows.entries()) {
      if (insertions.has(i)) out.push(...insertions.get(i));
      if (!replacements.has(i)) out.push(row);
      else if (replacements.get(i)) out.push(replacements.get(i));
    }
    return out;
  }

  window.KhDesktopTranscript = { project, clear() { pages.clear(); pending.clear(); }, prune() {
    for (const [key,page] of pages) {
      if (pages.size <= 256) break;
      if (!page.loading && !pending.has(page)) pages.delete(key);
    }
  }};
})();
