// Token 用量页（2026-11-29 精修版）：
// 数据由 Rust usage_index.rs（v3 互斥口径）与连接器 usage-summary.json 提供，
// 零第三方图表库，遵守减少动态效果，窗口隐藏时暂停轮询与粒子。
(function () {
  const invoke = () => window.__TAURI__?.core?.invoke;
  const $ = (id) => document.getElementById(id);
  const NS = 'http://www.w3.org/2000/svg';
  const reduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
  const RANGE_LABEL = { today: '今日 Token', '7d': '近 7 天 Token', '30d': '近 30 天 Token', all: '累计 Token' };
  const RIVER_TITLE = { today: '今天 24 小时', '7d': '近 7 天', '30d': '近 30 天', all: '按月汇总' };
  const ALL_AGENTS = [
    { key: 'codex', name: 'Codex', short: 'Codex', color: '#2a78d6', logo: 'brand/agent_codex.png' },
    { key: 'claude', name: 'Claude Code', short: 'Claude', color: '#d9773a', logo: 'brand/agent_claude.png' },
    { key: 'antigravity', name: '反重力', short: '反重力', color: '#1baf7a', logo: 'brand/agent_antigravity.png' },
    { key: 'dsh', name: 'DeepSeek', short: 'DSH', color: '#6250d6', logo: 'brand/agent_dsh.png' },
    { key: 'pi', name: 'Pi', short: 'Pi', color: '#0e9aa7', logo: 'brand/agent_pi.png' },
    { key: 'hermes', name: 'Hermes', short: 'Hermes', color: '#b862c7', logo: 'brand/agent_hermes.png' },
  ];
  const AGENT_MAP = Object.fromEntries(ALL_AGENTS.map((a) => [a.key, a]));
  const HEAT = ['#efe9df', '#f4d9c0', '#eca978', '#d9773a', '#8c3b15'];
  const MILESTONES = [1e6, 1e7, 1e8, 5e8, 1e9];

  let range = 'today', data = null, shownTotal = 0, lastRange = '', active = false, timer = null;
  let pendingRead = null, numberFrame = 0;
  let particles = [], raf = 0, celebrated = 0, lastRefreshKey = '', refreshing = false;
  let hiddenAgents = new Set();
  let knownBackends = [];

  function esc(s) {
    return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  function svgEl(tag, attrs = {}) {
    const e = document.createElementNS(NS, tag);
    for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
    return e;
  }

  function formatGrouped(n) {
    n = Math.max(0, Math.round(n || 0));
    const yi = Math.floor(n / 1e8), wan = Math.floor((n % 1e8) / 1e4), rem = n % 1e4;
    if (yi) return `${yi}<span class="u">亿</span>${String(wan).padStart(4, '0')}<span class="u">万</span>${String(rem).padStart(4, '0')}`;
    if (wan) return `${wan}<span class="u">万</span>${String(rem).padStart(4, '0')}`;
    return n.toLocaleString('zh-CN');
  }

  function formatCompact(n) {
    n = Math.max(0, Math.round(n || 0));
    if (n >= 1e8) return (n / 1e8).toFixed(n >= 1e9 ? 1 : 2) + '亿';
    if (n >= 1e4) return (n / 1e4).toFixed(n >= 1e6 ? 0 : 1) + '万';
    return n.toLocaleString('zh-CN');
  }

  function tierLabel(n) {
    if (n >= 1e9) return '十亿级';
    if (n >= 1e8) return '亿级';
    if (n >= 1e7) return '千万级';
    if (n >= 1e6) return '百万级';
    return '';
  }

  function modelColor(name) {
    const s = String(name || '').toLowerCase();
    if (s.includes('claude')) return '#d9773a';
    if (s.includes('gemini')) return '#1baf7a';
    if (s.includes('deepseek')) return '#6250d6';
    if (s.includes('gpt') || s.includes('codex') || /\bo[134]\b/.test(s)) return '#2a78d6';
    if (s.includes('glm') || s.includes('minimax') || s.includes('qwen')) return '#0e9aa7';
    return '#7b8794';
  }

  function formatResetShort(ts) {
    if (!ts) return '待刷新';
    const d = ts - Date.now();
    if (d <= 0) return '即将重置';
    const mins = Math.round(d / 60000);
    if (mins < 60) return `${mins}m 后重置`;
    const hours = Math.floor(mins / 60), rem = mins % 60;
    if (hours < 24) return rem ? `${hours}h${rem}m 后` : `${hours}h 后重置`;
    const dt = new Date(ts);
    const pad = (x) => String(x).padStart(2, '0');
    return `${dt.getMonth() + 1}/${dt.getDate()} ${pad(dt.getHours())}:${pad(dt.getMinutes())}`;
  }

  function floatTip(ev, html) {
    const tip = $('td-float-tip');
    if (!tip) return;
    if (!html) { tip.classList.add('hidden'); return; }
    tip.innerHTML = html;
    tip.classList.remove('hidden');
    const pad = 14;
    const w = tip.offsetWidth || 180, h = tip.offsetHeight || 60;
    let x = ev.clientX + pad, y = ev.clientY - h - 10;
    if (x + w > window.innerWidth - 10) x = ev.clientX - w - pad;
    if (y < 10) y = ev.clientY + pad;
    tip.style.left = `${Math.max(8, x)}px`;
    tip.style.top = `${Math.max(8, y)}px`;
  }

  function hideTip() {
    const tip = $('td-float-tip');
    if (tip) tip.classList.add('hidden');
  }

  function animateNumber(el, from, to, ms) {
    cancelAnimationFrame(numberFrame);
    if (reduced() || ms <= 0 || from === to) { el.innerHTML = formatGrouped(to); shownTotal = to; return; }
    const t0 = performance.now();
    const step = (now) => {
      const p = Math.min(1, (now - t0) / ms), ease = 1 - Math.pow(1 - p, 3);
      shownTotal = from + (to - from) * ease;
      el.innerHTML = formatGrouped(shownTotal);
      if (p < 1) numberFrame = requestAnimationFrame(step);
      else { shownTotal = to; el.innerHTML = formatGrouped(to); }
    };
    numberFrame = requestAnimationFrame(step);
  }

  function confetti() {
    if (reduced()) return;
    const hero = $('td-hero'); if (!hero) return;
    const colors = ['#2a78d6', '#d9773a', '#1baf7a', '#eab308', '#6250d6'];
    for (let i = 0; i < 24; i++) {
      const d = document.createElement('div');
      d.className = 'td-conf';
      d.style.background = colors[i % colors.length];
      d.style.left = (16 + Math.random() * 50) + '%'; d.style.top = '34%';
      hero.appendChild(d);
      const a = Math.random() * Math.PI * 2, v = 40 + Math.random() * 80;
      d.animate([
        { transform: 'translate(0,0) rotate(0deg)', opacity: 1 },
        { transform: `translate(${Math.cos(a) * v}px,${Math.sin(a) * v + 45}px) rotate(${360 * Math.random()}deg)`, opacity: 0 },
      ], { duration: 1100 + Math.random() * 500, easing: 'cubic-bezier(.1,.8,.2,1)' }).onfinish = () => d.remove();
    }
  }

  function drawHero(d, animate) {
    const agg = d.totals?.[range] || { input: 0, cached: 0, output: 0, reasoning: 0, total: 0 };
    const total = agg.total || 0;
    $('td-label').textContent = RANGE_LABEL[range] || '今日 Token';
    $('td-tier').textContent = tierLabel(total);
    const from = animate ? (lastRange === range ? shownTotal : 0) : total;
    animateNumber($('td-big'), from, total, animate ? (lastRange === range ? 560 : 880) : 0);
    if (range === 'today') {
      const m = MILESTONES.filter((x) => total >= x).pop() || 0;
      if (m && m > celebrated) { if (celebrated) confetti(); celebrated = m; }
    }
    const denom = (agg.cached || 0) + (agg.input || 0);
    $('td-hit').textContent = denom > 0 ? Math.round((agg.cached || 0) * 100 / denom) + '%' : '—';
    const vs = $('td-vs');
    if (range === 'today' && d.yesterdaySameTime > 0) {
      const pct = Math.round((total - d.yesterdaySameTime) * 100 / d.yesterdaySameTime);
      vs.innerHTML = `比昨天同时刻 <b class="${pct >= 0 ? 'up' : 'down'}">${pct >= 0 ? '+' : ''}${pct}%</b>`;
    } else {
      vs.textContent = '';
    }
    $('td-speed').textContent = formatCompact(d.live?.perMinute || 0);

    const running = new Set(d.live?.running || []);
    const badge = $('td-live-badge');
    if (badge) badge.classList.toggle('hidden', running.size === 0 && (d.live?.perMinute || 0) === 0);

    // Per-agent breakdown pills inside Hero card (fills lower area meaningfully)
    const pillsHost = $('td-agent-pills');
    if (pillsHost) {
      const agentTotals = d.agentTotals || {};
      const entries = ALL_AGENTS
        .map((a) => ({ ...a, value: agentTotals[a.key] || 0, live: running.has(a.key) }))
        .filter((a) => a.value > 0 || a.live)
        .sort((a, b) => b.value - a.value);
      if (!entries.length) {
        pillsHost.innerHTML = '<span class="subtle" style="font-size:11.5px;">该时段暂无智能体记录</span>';
      } else {
        pillsHost.innerHTML = entries.map((a) => {
          const pct = total > 0 && a.value > 0 ? a.value * 100 / total : 0;
          const share = !pct ? '' : pct < 1 ? '&lt;1%' : `${Math.round(pct)}%`;
          const amount = a.value > 0 ? formatCompact(a.value) : '运行中';
          return `<span class="td-agent-pill${a.live ? ' live' : ''}"><i style="background:${a.color}"></i><span>${esc(a.short)}</span><b>${esc(amount)}</b>${share ? `<span class="share">${share}</span>` : ''}</span>`;
        }).join('');
      }
    }
  }

  function ringColor(v) {
    if (v == null) return '#c4beb4';
    if (v < 15) return '#d94b41';
    if (v < 35) return '#d4821a';
    return '#158f55';
  }

  // Dual concentric ring gauge: NEVER draws a 0-length round-cap dot when null or 0.
  function ring(outer, inner, label, sub, resetText) {
    const R1 = 23, R2 = 17.5, C1 = 2 * Math.PI * R1, C2 = 2 * Math.PI * R2;
    const primary = outer ?? inner;
    const col1 = ringColor(outer), col2 = ringColor(inner);
    const low = primary != null && primary < 15 ? ' low' : '';
    const arc = (r, c, v, col, w) => {
      if (v == null || v <= 0) return '';
      const len = Math.max(0.5, c * Math.min(100, v) / 100);
      return `<circle class="arc" cx="28" cy="28" r="${r}" fill="none" stroke="${col}" stroke-width="${w}" stroke-linecap="round" stroke-dasharray="${len.toFixed(1)} ${c.toFixed(1)}" transform="rotate(-90 28 28)"/>`;
    };
    const track2 = inner != null ? `<circle cx="28" cy="28" r="${R2}" fill="none" stroke="rgba(128,120,108,.14)" stroke-width="3.4"/>` : '';
    const text = primary == null ? '—' : `${Math.round(primary)}%`;
    return `<div class="td-ring"><svg viewBox="0 0 56 56" class="${low}">
      <circle cx="28" cy="28" r="${R1}" fill="none" stroke="rgba(128,120,108,.18)" stroke-width="4.2"/>
      ${track2}
      ${arc(R1, C1, outer, col1, 4.2)}
      ${inner != null ? arc(R2, C2, inner, col2, 3.4) : ''}
      <text x="28" y="31.5" text-anchor="middle" font-size="11.5" font-weight="650" fill="currentColor">${text}</text>
    </svg>${label ? `<b title="${esc(label)}">${esc(label)}</b>` : ''}<small title="${esc(sub)}">${esc(sub)}</small>${resetText ? `<small title="${esc(resetText)}">${esc(resetText)}</small>` : ''}</div>`;
  }

  function rem(w) {
    if (!w) return null;
    if (w.remainingPercent != null) return Math.max(0, Math.min(100, Math.round(w.remainingPercent)));
    if (w.used != null) return Math.max(0, Math.min(100, Math.round(100 - w.used)));
    return null;
  }

  function staleNote(at) {
    if (!at || Date.now() - at < 3600e3) return '';
    const d = new Date(at);
    return `<div class="td-stale">旧于 ${d.getMonth() + 1}-${d.getDate()}</div>`;
  }

  function sevCls(v) {
    if (v == null) return 'is-muted';
    if (v < 15) return 'is-low';
    if (v < 35) return 'is-warn';
    return 'is-ok';
  }

  function formatObservedShort(at) {
    if (!at) return '';
    const d = new Date(at);
    if (Number.isNaN(d.getTime())) return '';
    const pad = (x) => String(x).padStart(2, '0');
    if (Date.now() - at >= 3600e3) return `旧于 ${d.getMonth() + 1}-${d.getDate()} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
    return `更新于 ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }

  function drawQuotas(q, d) {
    const host = $('td-quota'); if (!host) return;
    const running = new Set(d?.live?.running || []);
    const agentTotals = d?.agentTotals || {};
    const installedSet = new Set((knownBackends || []).filter((b) => b.installed !== false).map((b) => b.id));
    const seenAgents = new Set([...(d?.agents || []), ...Object.keys(agentTotals).filter((k) => (agentTotals[k] || 0) > 0), ...running]);
    const shouldIncludeNoQuota = (key) => installedSet.has(key) || seenAgents.has(key);

    const quotaBar = (label, val, resetTs) => {
      const cls = sevCls(val);
      const width = val == null ? 0 : Math.max(0, Math.min(100, val));
      return (
        `<div class="td-qcoll-row">` +
          `<div class="td-qcoll-row-top">` +
            `<span class="td-qcoll-row-lbl" title="${esc(label)}">${esc(label)}</span>` +
            `<strong class="td-qcoll-pct ${cls}">${val == null ? '—' : `${val}%`}</strong>` +
          `</div>` +
          `<div class="td-qcoll-bar ${cls}"><i style="width:${width}%"></i></div>` +
          `<div class="td-qcoll-meta"><span>${esc(formatResetShort(resetTs))}</span><span>${val == null ? '' : `已用 ${100 - val}%`}</span></div>` +
        `</div>`
      );
    };

    const cardHead = (agentKey, extraBadges = '') => {
      const meta = AGENT_MAP[agentKey] || { name: agentKey, color: '#7b8794', logo: '' };
      const isLive = running.has(agentKey);
      const tok = agentTotals[agentKey] || 0;
      return (
        `<div class="td-qcoll-head">` +
          `<div class="td-qcoll-agent">` +
            (meta.logo ? `<img src="${meta.logo}" alt="" class="td-qcoll-logo">` : `<i class="td-qcoll-dot" style="background:${meta.color}"></i>`) +
            `<strong>${esc(meta.name)}</strong>` +
            extraBadges +
            (isLive ? `<span class="td-qcoll-live">运行中</span>` : '') +
          `</div>` +
          (tok > 0 ? `<span class="td-qcoll-tok" title="当前时段 Token 用量">${esc(formatCompact(tok))}</span>` : '') +
        `</div>`
      );
    };

    const cards = [];
    const allRemainingPcts = [];
    let quotaAgentCount = 0;

    // 1. Codex
    if (q?.codex && (q.codex.fiveHour || q.codex.sevenDay)) {
      const h5 = rem(q.codex.fiveHour), d7 = rem(q.codex.sevenDay);
      if (h5 != null) allRemainingPcts.push(h5);
      if (d7 != null) allRemainingPcts.push(d7);
      quotaAgentCount += 1;
      const obs = q.codex.fiveHour?.observedAt || q.codex.sevenDay?.observedAt || null;
      const rows = [
        h5 != null ? quotaBar('5 小时剩余', h5, q.codex.fiveHour?.resetsAt) : '',
        d7 != null ? quotaBar(q.codex.sevenDay?.windowMinutes >= 28 * 1440 ? '30 天（月）剩余' : '7 天（周）剩余', d7, q.codex.sevenDay?.resetsAt) : '',
      ].filter(Boolean).join('');
      const planBadge = q.codex.plan ? `<span class="td-qbadge">${esc(q.codex.plan)}</span>` : '';
      const obsNote = formatObservedShort(obs);
      cards.push(
        `<article class="td-qcoll-card" data-qagent="codex">` +
          cardHead('codex', planBadge) +
          `<div class="td-qcoll-body">${rows}</div>` +
          (obsNote ? `<div class="td-qcoll-foot">${esc(obsNote)}</div>` : '') +
        `</article>`
      );
    } else if (shouldIncludeNoQuota('codex')) {
      cards.push(
        `<article class="td-qcoll-card is-empty" data-qagent="codex">` +
          cardHead('codex') +
          `<div class="td-qcoll-empty">暂未读取到周期额度，发一条对话或点刷新后同步</div>` +
        `</article>`
      );
    }

    // 2. Claude Code
    if (q?.claude && (q.claude.fiveHour || q.claude.sevenDay)) {
      const h5 = rem(q.claude.fiveHour), d7 = rem(q.claude.sevenDay);
      if (h5 != null) allRemainingPcts.push(h5);
      if (d7 != null) allRemainingPcts.push(d7);
      quotaAgentCount += 1;
      const obs = q.claude.fiveHour?.observedAt || q.claude.sevenDay?.observedAt || q.claude.at || null;
      const rows = [
        h5 != null ? quotaBar('5 小时剩余', h5, q.claude.fiveHour?.resetsAt) : '',
        d7 != null ? quotaBar('7 天（周）剩余', d7, q.claude.sevenDay?.resetsAt) : '',
      ].filter(Boolean).join('');
      // An outdated reading is named as such instead of leaving the card empty.
      const last = [['5 小时', q.claude.fiveHour], ['本周', q.claude.sevenDay]]
        .filter(([, w]) => w?.lastKnownRemainingPercent != null)
        .map(([name, w]) => `${name}剩余 ${Math.round(w.lastKnownRemainingPercent)}%`).join('，');
      const lastNote = last ? `上次读到：${last}` : '';
      const obsNote = formatObservedShort(obs);
      cards.push(
        `<article class="td-qcoll-card" data-qagent="claude">` +
          cardHead('claude') +
          (rows ? `<div class="td-qcoll-body">${rows}</div>` : `<div class="td-qcoll-empty">${esc(lastNote || '暂无最新额度')}</div>`) +
          (obsNote ? `<div class="td-qcoll-foot">${esc(obsNote)}</div>` : '') +
        `</article>`
      );
    } else if (shouldIncludeNoQuota('claude')) {
      cards.push(
        `<article class="td-qcoll-card is-empty" data-qagent="claude">` +
          cardHead('claude') +
          `<div class="td-qcoll-empty">暂未读取到周期额度，可点击右上角刷新同步</div>` +
        `</article>`
      );
    }

    // 3. Antigravity (ALL model groups — no truncation)
    if (q?.antigravity?.groups?.length) {
      const agGroups = q.antigravity.groups.map((g) => {
        const name = String(g.name || g.label || '模型组').replace(/\s*\/\s*/g, ' / ');
        const h5 = g.fiveHour ? rem(g.fiveHour) : (g.remainingPercent == null ? null : Math.round(g.remainingPercent));
        const d7 = g.sevenDay ? rem(g.sevenDay) : null;
        return {
          name,
          h5,
          h5Reset: g.fiveHour?.resetsAt || g.resetsAt || null,
          d7,
          d7Reset: g.sevenDay?.resetsAt || null,
        };
      }).filter((g) => g.h5 != null || g.d7 != null);
      if (agGroups.length) {
        quotaAgentCount += 1;
        for (const g of agGroups) {
          if (g.h5 != null) allRemainingPcts.push(g.h5);
          if (g.d7 != null) allRemainingPcts.push(g.d7);
        }
        const rows = agGroups.map((g) => {
          const parts = [];
          if (g.h5 != null) parts.push(quotaBar(g.d7 != null ? `${g.name} · 5h` : g.name, g.h5, g.h5Reset));
          if (g.d7 != null) parts.push(quotaBar(`${g.name} · 周`, g.d7, g.d7Reset));
          return parts.join('');
        }).join('');
        const planBadge = q.antigravity.plan ? `<span class="td-qbadge">${esc(q.antigravity.plan)}</span>` : '';
        const obsNote = formatObservedShort(q.antigravity.observedAt);
        const wideCls = agGroups.length >= 3 ? ' is-wide' : '';
        cards.push(
          `<article class="td-qcoll-card${wideCls}" data-qagent="antigravity">` +
            cardHead('antigravity', planBadge) +
            `<div class="td-qcoll-body${agGroups.length >= 3 ? ' is-multi' : ''}">${rows}</div>` +
            (obsNote ? `<div class="td-qcoll-foot">${esc(obsNote)}</div>` : '') +
          `</article>`
        );
      }
    } else if (shouldIncludeNoQuota('antigravity')) {
      cards.push(
        `<article class="td-qcoll-card is-empty" data-qagent="antigravity">` +
          cardHead('antigravity') +
          `<div class="td-qcoll-empty">暂未读取到反重力模型额度</div>` +
        `</article>`
      );
    }

    // 4. DeepSeek
    if (q?.dsh && q.dsh.balance != null) {
      quotaAgentCount += 1;
      const cur = q.dsh.currency === 'USD' ? '$' : '¥';
      const bal = Number(q.dsh.balance);
      const todayTxt = q.dsh.today != null ? `今日消费 ${cur}${Number(q.dsh.today).toFixed(2)}` : '按量计费';
      const isLow = bal < 10;
      cards.push(
        `<article class="td-qcoll-card" data-qagent="dsh">` +
          cardHead('dsh') +
          `<div class="td-qcoll-balance">` +
            `<div class="td-qcoll-money ${isLow ? 'is-low' : 'is-ok'}">${esc(cur)}${bal.toFixed(2)}</div>` +
            `<div class="td-qcoll-money-meta"><span>${esc(todayTxt)}</span><span class="td-qmoney-pill${isLow ? ' low' : ''}">${isLow ? '余额偏低' : '余额充足'}</span></div>` +
          `</div>` +
        `</article>`
      );
    } else if (shouldIncludeNoQuota('dsh')) {
      cards.push(
        `<article class="td-qcoll-card is-empty" data-qagent="dsh">` +
          cardHead('dsh') +
          `<div class="td-qcoll-empty">暂未读取到 DeepSeek 余额</div>` +
        `</article>`
      );
    }

    // 5. Pay-as-you-go / API-key agents (Pi, Hermes) when present/installed
    for (const key of ['pi', 'hermes']) {
      if (!shouldIncludeNoQuota(key)) continue;
      cards.push(
        `<article class="td-qcoll-card is-api" data-qagent="${key}">` +
          cardHead(key, '<span class="td-qbadge">按量</span>') +
          `<div class="td-qcoll-empty">使用自定义 API Key 按量计费，无周期配额限制</div>` +
        `</article>`
      );
    }

    const minPct = allRemainingPcts.length ? Math.min(...allRemainingPcts) : null;
    const summaryPill = quotaAgentCount
      ? `<span class="td-qcoll-summary ${sevCls(minPct)}">已汇总 ${quotaAgentCount} 家额度${minPct != null ? ` · 最低剩余 ${minPct}%` : ''}</span>`
      : `<span class="subtle">等待后台引擎同步各家额度</span>`;

    host.innerHTML = cards.length
      ? `<section class="td-card td-quota-card"><div class="td-card-head"><strong>全部智能体剩余额度合集</strong>${summaryPill}</div><div class="td-qcoll-grid">${cards.join('')}</div></section>`
      : `<section class="td-card td-quota-card"><div class="td-card-head"><strong>全部智能体剩余额度合集</strong></div><p class="subtle">khLink 后台引擎读取到 Codex、Claude Code、反重力或 DeepSeek 额度后会自动汇总显示在这里。</p></section>`;
  }

  // Monotone cubic Hermite spline (Fritsch-Carlson): smooth without undershooting below zero.
  function smoothPath(pts) {
    const n = pts.length;
    if (n < 2) return pts.map((p) => `${p[0].toFixed(1)},${p[1].toFixed(1)}`).join(' ');
    const dx = [], dy = [], m = [], t = new Array(n).fill(0);
    for (let i = 0; i < n - 1; i++) {
      dx[i] = pts[i + 1][0] - pts[i][0] || 1;
      dy[i] = pts[i + 1][1] - pts[i][1];
      m[i] = dy[i] / dx[i];
    }
    t[0] = m[0]; t[n - 1] = m[n - 2];
    for (let i = 1; i < n - 1; i++) t[i] = m[i - 1] * m[i] <= 0 ? 0 : (m[i - 1] + m[i]) / 2;
    for (let i = 0; i < n - 1; i++) {
      if (Math.abs(m[i]) < 1e-9) { t[i] = t[i + 1] = 0; continue; }
      const a = t[i] / m[i], b = t[i + 1] / m[i], s = a * a + b * b;
      if (s > 9) { const k = 3 / Math.sqrt(s); t[i] = k * a * m[i]; t[i + 1] = k * b * m[i]; }
    }
    let out = `M${pts[0][0].toFixed(1)},${pts[0][1].toFixed(1)}`;
    for (let i = 0; i < n - 1; i++) {
      const h = dx[i] / 3;
      out += ` C${(pts[i][0] + h).toFixed(1)},${(pts[i][1] + t[i] * h).toFixed(1)} ${(pts[i + 1][0] - h).toFixed(1)},${(pts[i + 1][1] - t[i + 1] * h).toFixed(1)} ${pts[i + 1][0].toFixed(1)},${pts[i + 1][1].toFixed(1)}`;
    }
    return out;
  }

  function drawRiver(d) {
    const svg = $('td-river'), axis = $('td-axis'), hover = $('td-hover'), legHost = $('td-river-legend');
    if (!svg) return;
    $('td-rtitle').textContent = RIVER_TITLE[range] || '趋势';
    const series = d.series || [];
    const present = ALL_AGENTS.filter((a) => (d.agents || []).includes(a.key) || series.some((p) => (p[a.key] || 0) > 0));
    const AGENTS = present.length ? present : ALL_AGENTS.slice(0, 2);
    const visibleAgents = AGENTS.filter((a) => !hiddenAgents.has(a.key));
    const drawAgents = visibleAgents.length ? visibleAgents : AGENTS;

    // Interactive legend pills
    if (legHost) {
      legHost.innerHTML = AGENTS.map((a) => {
        const off = hiddenAgents.has(a.key);
        return `<button type="button" class="td-leg-btn${off ? ' off' : ''}" data-agent="${a.key}" title="点击切换 ${esc(a.name)} 显示"><i style="background:${a.color}"></i>${esc(a.short)}</button>`;
      }).join('');
      legHost.querySelectorAll('.td-leg-btn').forEach((btn) => {
        btn.addEventListener('click', () => {
          const k = btn.dataset.agent;
          if (hiddenAgents.has(k)) hiddenAgents.delete(k);
          else if (AGENTS.length - hiddenAgents.size > 1) hiddenAgents.add(k);
          else hiddenAgents.clear();
          if (data && lastRange === range) drawRiver(data);
        });
      });
    }

    const W = 640, H = 176, padL = 38, padR = 10, padT = 12, padB = 10;
    const plotW = W - padL - padR, plotH = H - padT - padB;
    svg.innerHTML = '';
    const defs = svgEl('defs');
    drawAgents.forEach((a) => {
      const g = svgEl('linearGradient', { id: 'g-' + a.key, x1: 0, y1: 0, x2: 0, y2: 1 });
      g.append(svgEl('stop', { offset: '0%', 'stop-color': a.color, 'stop-opacity': '.52' }), svgEl('stop', { offset: '100%', 'stop-color': a.color, 'stop-opacity': '.06' }));
      defs.append(g);
    });
    svg.append(defs);

    const n = series.length || 1;
    const lim = Math.min(n - 1, d.nowIndex ?? n - 1);
    const totals = series.map((p) => drawAgents.reduce((s, a) => s + (p[a.key] || 0), 0));
    const max = Math.max(1, ...totals);
    const x = (i) => padL + (n === 1 ? plotW / 2 : (i / (n - 1)) * plotW);
    const y = (v) => padT + plotH - (v / max) * plotH;

    // Subtle horizontal gridlines + Y-axis labels
    [0, 0.5, 1].forEach((f) => {
      const yy = padT + plotH * (1 - f);
      svg.append(svgEl('line', { x1: padL, x2: W - padR, y1: yy.toFixed(1), y2: yy.toFixed(1), stroke: 'rgba(128,120,108,.16)', 'stroke-dasharray': f === 0 ? 'none' : '3 3' }));
      const lbl = svgEl('text', { x: padL - 5, y: (yy + 3.5).toFixed(1), 'text-anchor': 'end', 'font-size': '9.5', fill: 'var(--muted)' });
      lbl.textContent = f === 0 ? '0' : formatCompact(max * f);
      svg.append(lbl);
    });

    const base = new Array(n).fill(0);
    const smooth = range === 'today' || n <= 31;
    const activeDrawAgents = drawAgents.filter((a) => series.some((p) => (p[a.key] || 0) > 0));
    activeDrawAgents.forEach((a) => {
      const top = base.map((b, i) => b + (series[i]?.[a.key] || 0));
      const up = [], dn = [];
      for (let i = 0; i <= lim; i++) up.push([x(i), y(top[i])]);
      for (let i = lim; i >= 0; i--) dn.push([x(i), y(base[i])]);
      const pTop = smooth ? smoothPath(up) : 'M' + up.map((p) => p[0].toFixed(1) + ',' + p[1].toFixed(1)).join(' L');
      const pBot = smooth ? smoothPath(dn).replace(/^M/, 'L') : 'L' + dn.map((p) => p[0].toFixed(1) + ',' + p[1].toFixed(1)).join(' L');
      const area = svgEl('path', { d: `${pTop} ${pBot} Z`, fill: `url(#g-${a.key})` });
      const stroke = svgEl('path', { d: pTop, fill: 'none', stroke: a.color, 'stroke-width': '1.6', 'stroke-opacity': '.85' });
      svg.append(area, stroke);
      for (let i = 0; i < n; i++) base[i] = top[i];
    });

    if (range === 'today' && lim < n) {
      let domAgent = drawAgents[0];
      let domVal = -1;
      drawAgents.forEach((a) => { const v = series[lim]?.[a.key] || 0; if (v > domVal) { domVal = v; domAgent = a; } });
      const cx = x(lim), cy = y(base[lim] || 0);
      const col = domAgent?.color || '#2a78d6';
      svg.append(svgEl('circle', { cx: cx.toFixed(1), cy: cy.toFixed(1), r: 6.5, fill: col, 'fill-opacity': '.22' }));
      svg.append(svgEl('circle', { cx: cx.toFixed(1), cy: cy.toFixed(1), r: 3.4, fill: col, stroke: 'var(--surface)', 'stroke-width': '1.4' }));
    }

    const line = svgEl('line', { x1: 0, x2: 0, y1: padT, y2: H - padB, stroke: 'var(--ink)', 'stroke-opacity': '.28', 'stroke-dasharray': '3 3', visibility: 'hidden' });
    svg.append(line);

    const step = Math.max(1, Math.floor(n / 6));
    axis.innerHTML = series.map((p, i) => (i % step === 0 || i === n - 1) ? `<span>${esc(range === 'today' ? p.label + '时' : p.label)}</span>` : '').join('');

    svg.onmousemove = (ev) => {
      const r = svg.getBoundingClientRect();
      const relX = (ev.clientX - r.left) / r.width * W;
      const frac = Math.max(0, Math.min(1, (relX - padL) / plotW));
      const idx = Math.round(frac * (n - 1));
      const p = series[idx]; if (!p) return;
      const lx = x(idx);
      line.setAttribute('x1', lx); line.setAttribute('x2', lx); line.setAttribute('visibility', 'visible');
      const title = range === 'today' ? `${p.label}:00 – ${p.label}:59` : p.label;
      const activeParts = drawAgents.filter((a) => (p[a.key] || 0) > 0);
      const sum = activeParts.reduce((s, a) => s + (p[a.key] || 0), 0);
      hover.textContent = `${title} · 合计 ${formatCompact(sum)}`;
      const rowsHtml = activeParts.length
        ? activeParts.map((a) => `<div class="tip-row"><span><i class="tip-dot" style="background:${a.color}"></i>${esc(a.name)}</span><b>${formatCompact(p[a.key])}</b></div>`).join('')
        : '<div class="tip-row"><span>无 Token 记录</span><b>0</b></div>';
      floatTip(ev, `<div class="tip-title">${esc(title)}</div>${rowsHtml}${activeParts.length > 1 ? `<div class="tip-row" style="border-top:1px solid rgba(255,255,255,.15);margin-top:3px;padding-top:3px;"><span>合计</span><b>${formatCompact(sum)}</b></div>` : ''}`);
    };
    svg.onmouseleave = () => {
      line.setAttribute('visibility', 'hidden');
      hover.textContent = '移到图上看各家数值';
      hideTip();
    };
  }

  function drawBars(hostId, items, colorOf, labelOf, valueOf, maxRows) {
    const host = $(hostId); if (!host) return;
    const shown = items.slice(0, maxRows);
    const max = Math.max(1, ...shown.map(valueOf));
    host.innerHTML = shown.map((it) => {
      const pct = Math.max(2, valueOf(it) * 100 / max);
      return `<div class="td-item"><div class="t"><span title="${esc(labelOf(it))}">${esc(labelOf(it))}</span><span>${formatCompact(valueOf(it))}</span></div><div class="td-bar"><div style="background:${colorOf(it)}" data-w="${pct.toFixed(1)}%"></div></div></div>`;
    }).join('') || '<p class="subtle">该时段暂无记录。</p>';
    requestAnimationFrame(() => host.querySelectorAll('[data-w]').forEach((el, i) => {
      el.style.transitionDelay = (i * 35) + 'ms';
      el.style.width = el.dataset.w;
    }));
  }

  function drawComposition(c) {
    const host = $('td-comp'), lbl = $('td-complbl'), note = $('td-comp-note'); if (!host) return;
    const fresh = c?.input || 0;
    const cached = c?.cached || 0;
    const reasoning = Math.min(c?.output || 0, c?.reasoning || 0);
    const visibleOutput = Math.max(0, (c?.output || 0) - reasoning);
    const parts = [
      { name: '新输入', val: fresh, color: '#2a78d6' },
      { name: '缓存命中', val: cached, color: '#1baf7a' },
      { name: '输出', val: visibleOutput, color: '#d9773a' },
      { name: '推理', val: reasoning, color: '#7b5cd6' },
    ];
    const tot = parts.reduce((s, p) => s + p.val, 0) || 1;
    if (note) note.textContent = tot > 1 ? `共 ${formatCompact(tot)}` : '';
    host.innerHTML = parts.map((p) => `<div style="background:${p.color}" data-w="${(p.val * 100 / tot).toFixed(2)}%" title="${p.name} ${formatCompact(p.val)}"></div>`).join('');
    lbl.innerHTML = parts.map((p) => {
      const pct = p.val === 0 ? '0%' : (p.val * 100 / tot) < 1 ? (p.val * 100 / tot).toFixed(1) + '%' : Math.round(p.val * 100 / tot) + '%';
      return `<div class="lbl-row" title="${p.name} ${p.val.toLocaleString('zh-CN')}"><i style="background:${p.color}"></i><span>${p.name}</span> <b>${pct}</b> <span>${formatCompact(p.val)}</span></div>`;
    }).join('');
    requestAnimationFrame(() => host.querySelectorAll('[data-w]').forEach((el) => { el.style.width = el.dataset.w; }));
  }

  function drawHeat(heat) {
    const svg = $('td-heat'), tip = $('td-heat-tip'), stats = $('td-heat-stats'); if (!svg) return;
    svg.innerHTML = '';
    const days = heat || [];
    const positive = days.filter((v) => v > 0).sort((a, b) => a - b);
    const q = (p) => positive[Math.min(positive.length - 1, Math.floor(positive.length * p))] || 1;
    const cuts = [q(.25), q(.5), q(.75)];
    const level = (v) => !v ? 0 : v <= cuts[0] ? 1 : v <= cuts[1] ? 2 : v <= cuts[2] ? 3 : 4;

    const now = new Date(), cell = 9.8, gap = 2.0, step = cell + gap, topPad = 14;
    const totalCols = Math.ceil(days.length / 7);
    const offsetX = Math.max(0, (640 - totalCols * step) / 2);

    let lastMonth = -1;
    days.forEach((v, i) => {
      const col = Math.floor(i / 7), row = i % 7;
      const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() - (days.length - 1 - i));
      const m = d.getMonth();
      if (row === 0 && m !== lastMonth && col < totalCols - 1) {
        lastMonth = m;
        const ml = svgEl('text', { x: (offsetX + col * step).toFixed(1), y: 10, 'font-size': '9', fill: 'var(--muted)' });
        ml.textContent = `${m + 1}月`;
        svg.append(ml);
      }
      const ds = `${d.getFullYear()}-${String(m + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
      const r = svgEl('rect', {
        x: (offsetX + col * step).toFixed(1),
        y: (topPad + row * step).toFixed(1),
        width: cell,
        height: cell,
        rx: 2.2,
        fill: HEAT[level(v)],
      });
      r.style.transitionDelay = reduced() ? '0ms' : Math.min(520, col * 9) + 'ms';
      r.addEventListener('mousemove', (ev) => {
        tip.textContent = `${ds} · ${formatCompact(v)} Token`;
        floatTip(ev, `<div class="tip-title">${ds}</div><div class="tip-row"><span>消耗</span><b>${v ? formatCompact(v) + ' Token' : '无记录'}</b></div>`);
      });
      r.addEventListener('mouseleave', () => {
        tip.textContent = '每格一天，颜色越深用得越多';
        hideTip();
      });
      svg.append(r);
    });
    requestAnimationFrame(() => svg.querySelectorAll('rect').forEach((r) => { r.style.opacity = '1'; }));

    if (stats) {
      let streak = 0; for (let i = days.length - 1; i >= 0 && days[i] > 0; i--) streak++;
      const activeDays = positive.length;
      const best = Math.max(0, ...days);
      const sum = days.reduce((a, b) => a + b, 0);
      stats.innerHTML = [
        ['连续活跃', `${streak} 天`],
        ['活跃天数', `${activeDays} 天`],
        ['最忙一天', formatCompact(best)],
        ['活跃日均', formatCompact(activeDays ? sum / activeDays : 0)],
      ].map(([k, v]) => `<div><b>${v}</b><span>${k}</span></div>`).join('');
    }
  }

  function startParticles() {
    if (raf || reduced()) return;
    const svg = $('td-flow'); if (!svg) return;
    let last = performance.now();
    const tick = (now) => {
      if (!active || document.hidden) { raf = 0; return; }
      const dt = Math.min(0.05, (now - last) / 1000); last = now;
      const running = data?.live?.running || [];
      const activeList = running.length ? running.map((k) => AGENT_MAP[k]).filter(Boolean) : [];
      const speed = data?.live?.perMinute || 0;
      const rate = Math.min(10, speed / 35000 + (activeList.length ? 1.8 : 0));
      if (activeList.length && Math.random() < rate * dt * 2.5 && particles.length < 28) {
        const ag = activeList[Math.floor(Math.random() * activeList.length)];
        particles.push({ x: 326, y: 12 + Math.random() * 22, v: 65 + Math.random() * 55, r: 2.2 + Math.random() * 1.6, c: ag.color });
      }
      svg.innerHTML = '';
      particles = particles.filter((p) => (p.x -= p.v * dt) > -10);
      particles.forEach((p) => svg.append(svgEl('circle', { cx: p.x.toFixed(1), cy: p.y.toFixed(1), r: p.r.toFixed(1), fill: p.c, opacity: '.72' })));
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
  }

  function render(d, animate) {
    data = d;
    const scan = $('td-scan');
    if (scan) scan.textContent = d.scanning ? `正在整理历史记录 ${d.progress?.done || 0}/${d.progress?.total || 0}…` : '';
    drawHero(d, animate);
    drawQuotas(d.quotas, d);
    drawRiver(d);
    const projects = [...(d.projects || [])];
    if (d.otherProjects > 0) projects.push({ name: '其他项目', total: d.otherProjects, agent: '' });
    drawBars('td-projects', projects, (p) => AGENT_MAP[p.agent]?.color || '#9a9186', (p) => p.name, (p) => p.total, 6);
    drawComposition(d.composition);
    drawBars('td-models', d.models || [], (m) => modelColor(m.model), (m) => m.model, (m) => m.agg?.total || 0, 5);
    const key = [d.scanning, (d.heat || []).reduce((a, b) => a + b, 0), (d.projects || []).length, (d.agents || []).join(',')].join('|');
    if (animate || lastRange !== range || key !== lastRefreshKey) {
      drawHeat(d.heat);
      lastRefreshKey = key;
    }
    lastRange = range;
  }

  async function refresh(animate, forceScan = false) {
    const call = invoke(); if (!call) return;
    if (!animate && !forceScan && pendingRead?.range === range) return;
    if (forceScan && refreshing) return;
    const read = { range };
    pendingRead = read;
    document.querySelectorAll('#usage-view .td-ranges button').forEach(b => b.setAttribute('aria-selected', String(b.dataset.range === range)));
    if (range !== lastRange) $('td-scan').textContent = '正在读取用量…';
    const btn = $('td-refresh');
    if (forceScan) {
      refreshing = true;
      if (btn) { btn.classList.add('spinning'); btn.textContent = '刷新中…'; }
    }
    try {
      const d = await call('token_dashboard', { range, tzOffsetMin: -new Date().getTimezoneOffset(), refresh: forceScan });
      if (pendingRead === read) render(d, animate);
    } catch (e) {
      if (pendingRead === read) $('td-scan').textContent = '读取用量失败，可点击刷新重试。';
      console.error('token_dashboard', e);
    } finally {
      if (pendingRead === read) pendingRead = null;
      if (forceScan) {
        refreshing = false;
        if (btn) { btn.classList.remove('spinning'); btn.textContent = '刷新'; }
      }
    }
  }

  function isRemoteViewVisible() {
    const view = $('remote-view');
    return Boolean(view && !view.classList.contains('hidden'));
  }

  async function refreshMini() {
    if (document.hidden || active || !isRemoteViewVisible()) return;
    const call = invoke(); if (!call) return;
    try {
      const d = await call('token_dashboard', { range: 'today', tzOffsetMin: -new Date().getTimezoneOffset() });
      const t = $('td-mini-total'), sp = $('td-mini-speed'), line = $('td-mini-spark');
      if (t) t.innerHTML = formatGrouped(d.totals?.today?.total || 0);
      if (sp) sp.textContent = formatCompact(d.live?.perMinute || 0);
      if (line) {
        const s = d.live?.spark || [], max = Math.max(1, ...s);
        line.setAttribute('points', s.map((v, i) => `${(i / Math.max(1, s.length - 1) * 240).toFixed(1)},${(28 - v / max * 24).toFixed(1)}`).join(' '));
      }
    } catch {
      // Keep the last reading and navigation available until the next poll.
    }
  }

  function setActive(on) {
    active = on;
    hideTip();
    clearInterval(timer); timer = null;
    if (on) {
      refresh(true, false);
      startParticles();
      timer = setInterval(() => { if (!document.hidden) refresh(false, false); }, 5000);
    } else {
      pendingRead = null;
      cancelAnimationFrame(raf); raf = 0;
      cancelAnimationFrame(numberFrame);
      if (isRemoteViewVisible()) refreshMini();
    }
  }

  document.addEventListener('DOMContentLoaded', () => {
    document.querySelectorAll('#usage-view .td-ranges button').forEach((b) => {
      b.addEventListener('click', () => {
        if (range === b.dataset.range) return;
        range = b.dataset.range;
        refresh(true, false);
      });
    });
    $('td-replay')?.addEventListener('click', () => { if (data && lastRange === range) { lastRange = ''; shownTotal = 0; render(data, true); } });
    $('td-refresh')?.addEventListener('click', () => {
      refresh(true, true);
      window.KhChrome?.refreshQuotas?.(false);
    });
    $('token-mini')?.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); $('token-mini').click(); } });
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) {
        if (active) { refresh(false, false); startParticles(); }
        else if (isRemoteViewVisible()) refreshMini();
      }
    });
    refreshMini();
    setInterval(refreshMini, 15000);
  });

  function setKnownBackends(list) {
    knownBackends = Array.isArray(list) ? list : [];
    if (active && data) drawQuotas(data.quotas, data);
  }

  window.khTokenDashboard = { setActive, refresh, refreshMini, setKnownBackends };
})();
