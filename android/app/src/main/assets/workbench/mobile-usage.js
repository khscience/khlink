'use strict';

// The native usage formatter needs source IDs, clocks and visible Unicode lengths.
// Keep one projection for the currently displayed history, including across polling
// responses that decode identical replies into entirely new JS objects.
function createWorkbenchUsageProjection() {
  let previous = new Map();
  const countVisible = text => {
    if (!text || !text.trim()) return 0;
    let count = 0;
    for (const point of text) count++;
    return count;
  };
  return function project(members, items, grouped) {
    const next = new Map();
    for (const member of members) {
      next.set(member.id, { ...member, rows: [], cache: new Map() });
    }
    for (const item of items) {
      const thread = next.get(grouped ? item.threadId : members[0]?.id);
      if (!thread) continue;
      const type = grouped ? ({ agent: 'agentMessage', user: 'userMessage' })[item.kind] : item.type;
      if (type !== 'agentMessage' && type !== 'userMessage') continue;
      const prefix = thread.id + ':';
      if (grouped && !item.id?.startsWith(prefix)) continue;
      const id = grouped ? item.id.slice(prefix.length) : item.id;
      if (!id) continue;
      const old = previous.get(thread.id)?.cache.get(id);
      const text = !grouped && type === 'agentMessage' ? item.text || '' : '';
      const length = old?.text === text ? old.row.length : countVisible(text);
      // Legacy group entries inherit a timestamp for sorting and omit the
      // truncation flag. Never derive a speed or match a turn using that time.
      const raw = item.raw || item;
      const row = { id, type, order: item.order || 0, at: grouped ? 0 : Number(item.createdAt) || 0,
        sourceId: raw.sourceMessageId || '', length, truncated: grouped || Boolean(raw.truncated), status: item.status || '' };
      const same = old && old.row.type === type && old.row.order === row.order && old.row.at === row.at &&
        old.row.sourceId === row.sourceId && old.row.length === length && old.row.truncated === row.truncated && old.row.status === row.status;
      const stable = same ? old.row : row;
      thread.rows.push(stable);
      thread.cache.set(id, { text, row: stable });
    }
    for (const thread of next.values()) {
      if (!thread.rows.length) next.delete(thread.id);
      else if (grouped) thread.rows.sort((a, b) => a.order - b.order);
    }
    let changed = previous.size !== next.size;
    for (const thread of next.values()) {
      const old = previous.get(thread.id);
      if (!old || old.busy !== thread.busy || old.backend !== thread.backend || old.rows.length !== thread.rows.length ||
          thread.rows.some((row, index) => row !== old.rows[index])) changed = true;
    }
    previous = next;
    return changed ? Array.from(next.values(), ({ id, backend, busy, rows }) => ({ id, backend, busy, rows })) : null;
  };
}

if (typeof module !== 'undefined' && module.exports) module.exports = createWorkbenchUsageProjection;
