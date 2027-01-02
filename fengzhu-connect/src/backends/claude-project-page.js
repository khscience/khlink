// Turns the element list scripts/claude-desktop-project.ps1 reads from the
// Claude desktop window into a project's messages, threads and permission
// request. Pure functions: no window, no network.
const crypto = require('node:crypto');

const hash = (...parts) => crypto.createHash('sha1').update(JSON.stringify(parts)).digest('hex').slice(0, 20);
const squash = (text) => String(text || '').replace(/\s+/g, ' ').trim();
const PROJECT_URL = /^https:\/\/claude\.ai\/[a-z-]+\/project\/(chan_[A-Za-z0-9]+)/;
const THREAD_URL = /[?&]thread=(cmsg_[A-Za-z0-9]+)/;
// The Overview pane's groups (docs: claude-projects, "See what needs you").
const THREAD_GROUPS = { 'Ready for review': 'review', 'Waiting on you': 'waiting', Working: 'working', Landing: 'landing', Idle: 'idle', Resolved: 'resolved' };
const GROUP_HEADING = new RegExp(`^(${Object.keys(THREAD_GROUPS).join('|')})(?: · (\\d+))?$`);
// Windows names the kind of an element in its own language.
const KINDS = { 标题: 'heading', 標題: 'heading', heading: 'heading', 代码: 'code', 程式碼: 'code', code: 'code', 紧急: 'strong', 緊急: 'strong', strong: 'strong', time: 'time', 时间: 'time', 時間: 'time' };

function parsePageTree(content) {
  const root = { type: 'Root', kind: '', name: '', value: '', children: [] };
  const stack = [root];
  const plain = (text) => String(text || '').replace(/\\(\\|n|t)/g, (_, c) => (c === 'n' ? '\n' : c === 't' ? '\t' : '\\'));
  for (const line of String(content || '').replace(/^\uFEFF/, '').split(/\r?\n/)) {
    if (!line) continue;
    const [depth, type, kind, name, value] = line.split('\t');
    const level = Number(depth);
    if (!Number.isInteger(level) || level < 0 || level >= stack.length) continue;
    const node = { type, kind: KINDS[String(kind || '').toLowerCase()] || '', name: plain(name), value: plain(value), children: [] };
    stack.length = level + 1;
    stack[level].children.push(node);
    stack.push(node);
  }
  return root;
}

function* walk(node) { for (const child of node.children) { yield child; yield* walk(child); } }
function find(node, test) { for (const child of walk(node)) if (test(child)) return child; return null; }
function textOf(node) { return node.children.length ? node.children.map(textOf).join('') : node.type === 'Text' ? node.name : ''; }

// ---- times ------------------------------------------------------------------
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
/** "8:13 AM" (today), "Jan 1, 11:22 PM" or "Dec 31, 2026, 7:00 PM" as epoch ms; 0 when unreadable. */
function messageTime(label, now = Date.now()) {
  const text = squash(label);
  const clock = text.match(/(上午|下午)?\s*(\d{1,2}):(\d{2})\s*(AM|PM)?$/i);
  if (!clock) return 0;
  const half = clock[4]?.toUpperCase() || (clock[1] === '下午' ? 'PM' : clock[1] === '上午' ? 'AM' : '');
  let hour = Number(clock[2]);
  if (half) hour = (hour % 12) + (half === 'PM' ? 12 : 0);
  const today = new Date(now);
  const date = text.slice(0, clock.index).replace(/[,，\s]+$/, '');
  const at = (year, month, day) => new Date(year, month, day, hour, Number(clock[3])).getTime();
  if (!date) {
    const time = at(today.getFullYear(), today.getMonth(), today.getDate());
    // A page read just after midnight can still show last night's short time.
    return time > now + 5 * 60_000 ? at(today.getFullYear(), today.getMonth(), today.getDate() - 1) : time;
  }
  const english = date.match(/^([A-Za-z]{3})[a-z]*\.? (\d{1,2})(?:,? (\d{4}))?$/);
  const chinese = date.match(/^(?:(\d{4})年)?(\d{1,2})月(\d{1,2})日$/);
  const month = english ? MONTHS.indexOf(english[1].toLowerCase()) : chinese ? Number(chinese[2]) - 1 : -1;
  if (month < 0) return 0;
  const day = Number(english ? english[2] : chinese[3]); const year = Number(english ? english[3] : chinese[1]);
  if (year) return at(year, month, day);
  const time = at(today.getFullYear(), month, day);
  return time > now + 86_400_000 ? at(today.getFullYear() - 1, month, day) : time;
}

// ---- message text -------------------------------------------------------------
const INLINE = new Set(['Text', 'Hyperlink', 'Button', 'Image']);
const SKIP_BUTTON = /^(?:Show message actions\b|Download\b|Forwarded from project chat$|Open \d+ images?$|Copy\b|Add reaction$|.+ reactions?: \d+$)/;
const isInline = (node) => INLINE.has(node.type) && node.kind !== 'heading' && node.kind !== 'time';

function inline(node) {
  if (node.type === 'Image') return '';
  if (node.type === 'Hyperlink') {
    const label = squash(textOf(node)) || squash(node.name);
    return /^https?:\/\//.test(node.value) ? `[${label.replace(/[[\]]/g, '')}](${node.value})` : label;
  }
  if (node.type === 'Button') {
    if (SKIP_BUTTON.test(node.name)) return '';
    const file = node.name.match(/^(?:View image|ZIP|[A-Z]{2,5}) (.+\.[A-Za-z0-9]{1,8})$/);
    // A file named inside a sentence: "name.zip — folder/name.zip".
    return file ? `\`${file[1]}\`` : node.name.split(' — ')[0];
  }
  const body = node.children.length ? node.children.map(inline).join('') : node.name;
  if (node.kind === 'code') return body.trim() ? `\`${body}\`` : '';
  if (node.kind === 'strong') return body.trim() ? `**${body}**` : '';
  return body;
}

const STEP_MARKS = [['in progress', '◐ '], ['not done', '☐ '], ['done', '☑ ']];
function listLines(list, indent = '') {
  const lines = [];
  for (const item of list.children.filter((child) => child.type === 'ListItem')) {
    const parts = []; const nested = [];
    const visit = (node) => {
      for (const child of node.children) {
        if (child.type === 'List') nested.push(...listLines(child, `${indent}  `));
        else if (isInline(child)) parts.push(inline(child));
        else visit(child);
      }
    };
    visit(item);
    const raw = item.children.length ? parts.join('') : item.name;
    const number = raw.match(/^\s*(\d+)[.)]\s+/);
    const body = raw.replace(/^\s*(?:[•◦▪‣]|\d+[.)])\s+/, '').trim();
    // A thread's step list says each step's state only in the row's own name.
    const mark = STEP_MARKS.find(([state]) => item.name === `${state}${squash(body)}`)?.[1] || '';
    if (body || nested.length) lines.push(`${indent}${number ? `${number[1]}.` : '-'} ${mark}${body}`, ...nested);
  }
  return lines;
}

function tableLines(table) {
  const rows = [];
  const visit = (node) => {
    const cells = node.children.filter((child) => ['DataItem', 'HeaderItem', 'Custom', 'Header'].includes(child.type) && !child.children.some((c) => c.type === 'DataItem' || c.type === 'HeaderItem'));
    if (cells.length > 1) rows.push(cells.map((cell) => squash(textOf(cell) || cell.name).replace(/\|/g, '\\|')));
    else node.children.forEach(visit);
  };
  visit(table);
  if (!rows.length) return [];
  return [`| ${rows[0].join(' | ')} |`, `|${' --- |'.repeat(rows[0].length)}`, ...rows.slice(1).map((row) => `| ${row.join(' | ')} |`)];
}

function blocks(node, out) {
  let line = [];
  const flush = () => { const text = line.join('').trim(); if (text) out.push(text); line = []; };
  for (const child of node.children) {
    if (child.type === 'Group' && /^Permission request\b/.test(child.name)) { flush(); continue; }
    if (['StatusBar', 'Separator', 'Edit', 'ToolBar'].includes(child.type) || child.kind === 'time') { flush(); continue; }
    if (child.kind === 'heading') {
      flush();
      const text = squash(textOf(child) || child.name);
      if (text && !/^(?:You said|Claude responded):/.test(text)) out.push(`### ${text}`);
    } else if (child.type === 'List') { flush(); const lines = listLines(child); if (lines.length) out.push(lines.join('\n')); }
    else if (['Table', 'DataGrid'].includes(child.type)) { flush(); const lines = tableLines(child); if (lines.length) out.push(lines.join('\n')); }
    else if (isInline(child)) line.push(inline(child));
    else { flush(); blocks(child, out); }
  }
  flush();
}

// ---- messages -------------------------------------------------------------------
const DATE_LINE = /^(?:Mon|Tues|Wednes|Thurs|Fri|Satur|Sun)day, ([A-Z][a-z]+ \d{1,2}, \d{4})(?: at (\d{1,2}:\d{2} [AP]M))?$/;

// A thread's card in the project's conversation: its title, perhaps with the
// step it is on, then its state.
const CARD_STATES = { 'Needs your approval': '等你批准', 'Needs attention': '等你处理', 'Waiting on you': '等你处理', 'Needs your input': '等你回复', Working: '进行中', Running: '进行中', Done: '已完成', Finished: '已完成', Failed: '失败', Stopped: '已停止' };
function threadCards(parts, titles, buttons, linkOf = () => '') {
  const out = [];
  // A finished thread is folded away in the list, so its title is not there to
  // compare with: its card is known as a button that carries a state.
  const cardTitle = (part, next) => {
    const listed = titles.filter((name) => part === name || part.startsWith(`${name} Step `) || part === `${name} Resolved`).sort((a, b) => b.length - a.length)[0];
    if (listed || !buttons.has(part)) return listed;
    const named = part.match(/^(.+?) (?:Step \d+ of \d+\b.*|Resolved)$/);
    return named ? named[1] : CARD_STATES[next] ? part : '';
  };
  for (let i = 0; i < parts.length; i++) {
    const title = cardTitle(parts[i], parts[i + 1]);
    if (!title) { out.push(parts[i]); continue; }
    const step = parts[i].match(/ Step (\d+) of (\d+)/);
    const resolved = parts[i] === `${title} Resolved`;
    const state = resolved ? '已完成' : CARD_STATES[parts[i + 1]] || ''; if (state && !resolved) i++;
    const notes = [step ? `第 ${step[1]}/${step[2]} 步` : '', state].filter(Boolean).join('，');
    // Tapping the name on the phone opens that thread.
    const link = linkOf(title); const name = link ? `[${title.replace(/[\\[\]]/g, '\\$&')}](#${link})` : title;
    out.push(`> 线程：${name}${notes ? `（${notes}）` : ''}`);
  }
  return out;
}

function readMessages(feed, key, now, threads = []) {
  const titles = threads.map((thread) => thread.title);
  const linkOf = (title) => { const same = threads.filter((thread) => thread.title === title); return same.length === 1 ? `claude-project:${key}:${same[0].id}` : ''; };
  const items = []; const seen = new Map();
  for (const article of walk(feed)) {
    if (article.type !== 'Group' || !/^Message \d+$/.test(article.name)) continue;
    const heading = find(article, (node) => node.kind === 'heading' && /^(?:You said|Claude responded):/.test(node.name));
    const fromYou = heading ? heading.name.startsWith('You said:') : !!find(article, (node) => node.type === 'Text' && node.name === 'You');
    if (!heading && !fromYou) continue; // "2 messages from coordinator": activity, not a message
    const clock = find(article, (node) => node.kind === 'time');
    // A new message only says "now"; the full time stands next to it.
    const stamp = clock && find(article, (node) => node.type === 'Text' && !!node.name.match(DATE_LINE)?.[2])?.name.match(DATE_LINE);
    const at = !clock ? 0 : stamp ? messageTime(`${stamp[1]} ${stamp[2]}`, now) : messageTime(textOf(clock) || clock.name, now);
    // Without its time a reply is still being written: it is read again.
    if (!at) continue;
    const out = []; blocks(article, out);
    const buttons = new Set([...walk(article)].filter((node) => node.type === 'Button').map((node) => squash(node.name)));
    const text = threadCards(out, titles, buttons, linkOf).filter((part) => part !== 'You' && !DATE_LINE.test(part) && !/^\d+ outputs? added by Claude$/.test(part)).join('\n\n').trim();
    if (!text) continue;
    const type = fromYou ? 'userMessage' : 'agentMessage';
    // Row numbers shift when older messages load and a day-old time gains its
    // date, so a message is known by its minute, sender and place in that minute.
    const slot = `${type}:${at}`; const nth = seen.get(slot) || 0; seen.set(slot, nth + 1);
    items.push({ id: `proj-${hash(key, type, at, nth)}`, order: at + items.length, type, text, at });
  }
  return items;
}

function readThreads(root, projectId) {
  const threads = []; let group = null; const counts = {};
  for (const node of walk(root)) {
    const heading = node.type === 'Text' && node.kind === 'heading' ? squash(node.name).match(GROUP_HEADING) : null;
    if (heading) { group = THREAD_GROUPS[heading[1]]; counts[group] = Number(heading[2]) || 0; continue; }
    if (!group || node.type !== 'Hyperlink' || node.value.match(PROJECT_URL)?.[1] !== projectId) continue;
    const id = node.value.match(THREAD_URL)?.[1];
    if (!id || threads.some((thread) => thread.id === id)) continue;
    // The link's name adds marks such as "Unread"; its first text is the title alone.
    const name = squash(node.name); const own = squash(find(node, (child) => child.type === 'Text' && !!squash(child.name))?.name || '');
    threads.push({ id, title: own && name.startsWith(own) ? own : name.replace(/ Unread$/, '') || own, group });
  }
  // Every open thread is in view: only then does a missing one mean finished.
  threads.complete = Object.keys(counts).length > 0 && Object.entries(counts).every(([name, count]) => name === 'resolved' || threads.filter((thread) => thread.group === name).length >= count);
  return threads;
}

// What the request says, in the words answering compares against the window.
function readPermission(feed) {
  const box = find(feed, (node) => node.type === 'Group' && /^Permission request\b/.test(node.name));
  if (!box) return null;
  const texts = [box.name, ...[...walk(box)].filter((node) => node.type === 'Text' && node.name).map((node) => node.name)];
  const buttons = [...walk(box)].filter((node) => node.type === 'Button').map((node) => node.name);
  const expect = squash(texts.join(' '));
  const sent = find(box, (node) => node.type === 'List' && node.name === 'What Claude sent');
  const details = sent ? [...new Set([...walk(sent)].filter((node) => node.type === 'ListItem' && !node.children.some((child) => child.type === 'List' || child.type === 'Button')).map((node) => squash([...walk(node)].filter((child) => child.type === 'Text' && !child.children.length && child.name.trim() !== '•').map((child) => child.name).join(' ')) || squash(node.name)))] : [];
  const action = squash(box.name.replace(/^Permission request:?\s*/, ''));
  return { requestId: `project-${hash(expect)}`, action, expect, details, answerable: buttons.includes('Allow once') && buttons.includes('Deny') };
}

/** A project page as read by mode read: its own conversation, or one thread's. */
function parseProjectPage(content, url, now = Date.now()) {
  const projectId = String(url || '').match(PROJECT_URL)?.[1];
  if (!projectId) return null;
  const root = parsePageTree(content);
  const threadId = String(url).match(THREAD_URL)?.[1] || null;
  const rename = find(root, (node) => node.type === 'Button' && /, rename project$/.test(node.name));
  const feed = (name) => find(root, (node) => node.type === 'Group' && node.name === name);
  // The Stop button replaces Send: look after each conversation's own box.
  const order = [...walk(root)];
  const busy = (box) => {
    const at = order.findIndex((node) => node.type === 'Edit' && node.name === box);
    for (let i = at + 1; at >= 0 && i < order.length && order[i].type !== 'Edit'; i++) {
      if (order[i].type === 'Button' && /^(?:Stop|Interrupt)\b/.test(order[i].name)) return true;
      if (order[i].type === 'Button' && /^Send\b/.test(order[i].name)) return false;
    }
    return false;
  };
  const threads = threadId ? null : readThreads(root, projectId);
  const chat = feed('Chat messages'); const thread = threadId ? feed('Thread messages') : null;
  return {
    projectId, threadId, title: rename ? rename.name.replace(/, rename project$/, '') : '',
    // Read with its threads, or the cards above its replies could not be told apart.
    messages: chat && !threadId ? readMessages(chat, projectId, now, threads) : [],
    busy: busy('Write your prompt to Claude'),
    threads,
    threadsShown: !threadId && !!find(root, (node) => node.type === 'Edit' && node.name === 'Search threads'),
    ...(thread ? { thread: { messages: readMessages(thread, `${projectId}:${threadId}`, now), busy: busy('Write your reply to Claude'), permission: readPermission(thread) } } : {}),
  };
}

/** The Projects page: every project with its id. */
function parseProjectList(content) {
  const projects = [];
  for (const node of walk(parsePageTree(content))) {
    const id = node.type === 'Hyperlink' ? node.value.match(PROJECT_URL)?.[1] : null;
    if (!id || THREAD_URL.test(node.value) || projects.some((project) => project.id === id)) continue;
    projects.push({ id, label: squash(node.name) });
  }
  // The row's link also says whose project it is ("test Personal"); the menu
  // button beside it holds the plain name.
  const names = [...walk(parsePageTree(content))].filter((node) => node.type === 'Button' && node.name.startsWith('More options for ')).map((node) => squash(node.name.slice(17)));
  return projects.map(({ id, label }) => ({ id, title: names.filter((name) => label === name || label.startsWith(`${name} `)).sort((a, b) => b.length - a.length)[0] || label }));
}

/** Project rows in the sidebar: a button (sessions are links) followed by its own menu. */
function parseSidebarProjects(content) {
  const all = [...walk(parsePageTree(content))];
  // Beyond the sidebar, the open conversation's header looks just like a row.
  const end = all.findIndex((node) => node.type === 'Group' && node.name === 'Primary pane');
  const nodes = all.slice(0, end < 0 ? all.length : end).filter((node) => node.type === 'Button' || node.type === 'Hyperlink');
  const rows = [];
  for (let i = 0; i + 1 < nodes.length; i++) {
    const menu = nodes[i + 1].type === 'Button' && nodes[i + 1].name.match(/^More options for (.+)$/);
    if (!menu || nodes[i].type !== 'Button') continue;
    const title = squash(menu[1]); const label = squash(nodes[i].name);
    if (label !== title && !label.startsWith(`${title}, `)) continue;
    rows.push({ title, waiting: Number(label.match(/, (\d+) threads? waiting on you/)?.[1] || 0) });
  }
  return rows;
}

module.exports = { parsePageTree, parseProjectPage, parseProjectList, parseSidebarProjects, messageTime, squash };
