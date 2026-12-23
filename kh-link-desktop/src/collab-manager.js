(function (root) {
  'use strict';

  const esc = value => String(value ?? '').replace(/[&<>"']/g, ch => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' })[ch]);
  const date = value => {
    const d = new Date(Number(value) || value);
    return Number.isNaN(d.getTime()) ? '' : d.toLocaleString('zh-CN', { month:'2-digit', day:'2-digit', hour:'2-digit', minute:'2-digit' });
  };
  let dialog, group, data, page = 'documents', documentPath = '', request = 0;

  function shell() {
    if (dialog) return;
    dialog = document.createElement('dialog');
    dialog.className = 'collab-manager';
    dialog.setAttribute('aria-label', '协作资料');
    document.body.append(dialog);
    dialog.addEventListener('click', onClick);
    dialog.addEventListener('close', () => { request++; });
  }

  function header(title, back = false) {
    return `<header class="cm-header"><div>${back ? '<button class="cm-icon" data-cm="back" aria-label="返回资料列表">‹</button>' : ''}<div><h2>${esc(title)}</h2><p>${esc(group.name || '协作群')}</p></div></div><button class="cm-icon" data-cm="close" aria-label="关闭">×</button></header>`;
  }

  function tabs() {
    return `<nav class="cm-tabs" aria-label="资料分类"><button data-cm="documents" aria-pressed="${page === 'documents'}">协作文档 <span>${data.documents.length}</span></button><button data-cm="communication" aria-pressed="${page === 'communication'}">通信记录 <span>${data.communication.length}</span></button><button data-cm="teamwork" aria-pressed="${page === 'teamwork'}">工作记录 <span>${data.teamwork.length}</span></button></nav>`;
  }

  function documents() {
    if (!data.directoryAvailable) return '<div class="cm-empty">当前群组暂无可用的协作目录</div>';
    if (!data.documents.length) return '<div class="cm-empty">暂无协作文档</div>';
    return '<div class="cm-files">' + data.documents.map((file, index) => `<button class="cm-file" data-cm="open" data-index="${index}"><span class="cm-file-icon" aria-hidden="true">▤</span><span class="cm-file-main"><strong>${esc(file.name)}</strong><small>${esc(file.path)}${file.modifiedAt ? ' · ' + esc(date(file.modifiedAt)) : ''}</small></span><span class="cm-chevron" aria-hidden="true">›</span></button>`).join('') + '</div>';
  }

  function communication() {
    if (!data.communication.length) return `<div class="cm-empty">${data.communicationReadError ? '通信记录暂时无法读取' : '暂无通信记录'}</div>`;
    const note = data.communicationReadError ? '部分通信记录暂时无法读取。' : '部分历史记录只包含摘要。';
    return `<p class="cm-note">${note}</p><div class="cm-events">` + [...data.communication].reverse().map(event => {
      const deliveries = Array.isArray(event.deliveries) ? event.deliveries : [];
      const messages = deliveries.map(delivery => {
        const member = (group.members || []).find(item => item.threadId === delivery.threadId);
        const name = member?.name || member?.role || '成员';
        return `<div class="cm-delivery"><strong>发给 ${esc(name)}</strong><p>${esc(delivery.text)}</p>${delivery.truncated ? '<small>内容较长，记录已截断</small>' : ''}</div>`;
      }).join('');
      return `<article class="cm-event"><span class="cm-dot"></span><div><div class="cm-event-head"><strong>${esc(({handoff:'转交',broadcast:'广播',mention:'派发',dispatch:'派发',supervisor:'主管派发',pipeline:'接力',system:'群组动态'})[event.kind] || '协作动态')}</strong><time>${esc(date(event.at))}</time></div><p>${esc(event.text || [event.fromName, event.toRoles].filter(Boolean).join(' → ') || '协作状态已更新')}</p>${messages}</div></article>`;
    }).join('') + '</div>';
  }

  function teamwork() {
    if (!data.teamwork.length) return '<div class="cm-empty">暂无工作记录</div>';
    return (data.teamworkTruncated ? '<p class="cm-note">显示最近的工作记录</p>' : '') + '<div class="cm-events">' + [...data.teamwork].reverse().map(event => `<article class="cm-event"><span class="cm-dot"></span><div><div class="cm-event-head"><strong>${esc(event.name || event.role || '成员')}${event.name && event.role && event.name !== event.role ? ' · ' + esc(event.role) : ''}</strong><time>${esc(date(event.at))}</time></div><p>${esc([`${Number(event.commands) || 0} 条命令`, event.failed ? `${Number(event.failed)} 条失败` : '', event.files?.length ? `${event.files.length} 个文件` : ''].filter(Boolean).join(' · '))}</p>${event.files?.length ? `<div class="cm-paths">${event.files.map(f => `<span>${esc(f)}</span>`).join('')}</div>` : ''}${event.errors?.length ? `<p class="cm-error">${esc(event.errors.join('；'))}</p>` : ''}</div></article>`).join('') + '</div>';
  }

  function render() {
    dialog.innerHTML = header('协作资料') + (data ? tabs() + `<div class="cm-body">${page === 'documents' ? documents() : page === 'communication' ? communication() : teamwork()}</div>` : '<div class="cm-body"><div class="cm-empty">正在加载…</div></div>');
  }

  async function load() {
    const id = ++request;
    data = null; render();
    try {
      const result = await root.KhWorkbench.api('GET', `/workbench/groups/${encodeURIComponent(group.id)}/collab/overview`);
      if (id !== request || !dialog.open) return;
      if (!result || result.error) throw new Error(result?.error || '资料暂不可用');
      data = { ...result, documents: result.documents || [], communication: result.communication || [], teamwork: result.teamwork || [] };
      render();
    } catch (error) {
      if (id !== request || !dialog.open) return;
      dialog.innerHTML = header('协作资料') + `<div class="cm-body"><div class="cm-empty">${esc(error.message || error)}<br><button data-cm="retry">重试</button></div></div>`;
    }
  }

  async function openDocument(path) {
    documentPath = path;
    const id = ++request;
    dialog.innerHTML = header(path.split(/[\\/]/).pop(), true) + '<div class="cm-body"><div class="cm-empty">正在加载文档…</div></div>';
    try {
      const result = await root.KhWorkbench.api('GET', `/workbench/groups/${encodeURIComponent(group.id)}/collab/document?path=${encodeURIComponent(path)}`);
      if (id !== request || !dialog.open) return;
      if (!result || result.error) throw new Error(result?.error || '文档暂不可用');
      const body = /\.md$/i.test(path) && root.KhWorkbenchMd ? root.KhWorkbenchMd.renderMarkdown(result.content) : `<pre>${esc(result.content)}</pre>`;
      dialog.innerHTML = header(result.name || path, true) + `<div class="cm-body cm-document wb"><div class="wb-msg-bubble">${body}</div></div>`;
    } catch (error) {
      if (id !== request || !dialog.open) return;
      dialog.innerHTML = header(path, true) + `<div class="cm-body"><div class="cm-empty">${esc(error.message || error)}<br><button data-cm="retry-document">重试</button></div></div>`;
    }
  }

  function onClick(event) {
    if (event.target === dialog) { dialog.close(); return; }
    const copyBtn = event.target.closest?.('[data-copy-code]');
    if (copyBtn) {
      let text = '';
      try { text = decodeURIComponent(copyBtn.dataset.copyCode || ''); } catch { text = copyBtn.dataset.copyCode || ''; }
      const write = root.KhWorkbench?.copyToClipboard
        ? root.KhWorkbench.copyToClipboard(text)
        : navigator.clipboard?.writeText(text);
      Promise.resolve(write).then(() => {
        copyBtn.textContent = '已复制';
        copyBtn.classList?.add('is-copied');
        setTimeout(() => { copyBtn.textContent = '复制'; copyBtn.classList?.remove('is-copied'); }, 1400);
      }).catch(() => root.toast?.('复制失败'));
      return;
    }
    const pathBtn = event.target.closest?.('[data-open-path]');
    if (pathBtn) {
      const targetPath = pathBtn.dataset.openPath;
      if (targetPath) {
        const lineStart = Number(pathBtn.dataset.lineStart) || 0;
        const lineEnd = Number(pathBtn.dataset.lineEnd) || lineStart;
        const ctx = root.KhWorkbench?.getContext?.() || {};
        const cwd = pathBtn.closest?.('[data-source-cwd]')?.dataset.sourceCwd || group?.cwd || ctx.cwd || '';
        if (root.KhChrome?.openFile) {
          dialog.close();
          root.KhChrome.openFile(targetPath, { lineStart, lineEnd, cwd });
        } else if (typeof root.KhMobileWorkbench?.openFile === 'function') {
          dialog.close();
          root.KhMobileWorkbench.openFile(targetPath, { lineStart, lineEnd, cwd });
        } else if (root.__TAURI__?.core?.invoke) {
          root.__TAURI__.core.invoke('workbench_open_path', { path: targetPath, cwd, kind: 'explorer' })
            .catch(err => root.toast?.(String(err)));
        }
      }
      return;
    }
    const button = event.target.closest('[data-cm]');
    if (!button) return;
    const action = button.dataset.cm;
    if (action === 'close') dialog.close();
    else if (action === 'back') { request++; render(); }
    else if (action === 'retry') load();
    else if (action === 'retry-document') openDocument(documentPath);
    else if (action === 'open') { const file = data?.documents[Number(button.dataset.index)]; if (file) openDocument(file.path); }
    else if (['documents','communication','teamwork'].includes(action)) { page = action; render(); }
  }

  root.KhCollabManager = { open(selectedGroup) {
    if (!selectedGroup?.id) return;
    shell(); group = selectedGroup; page = 'documents';
    if (!dialog.open) dialog.showModal();
    load();
  } };
})(typeof window === 'undefined' ? globalThis : window);
