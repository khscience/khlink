// Reproduce the desktop acknowledgement/queue race in the real mobile WebView.
(() => {
  const serveIndex = request;
  const rows = [{id:'old-desktop-row', origin:'desktop', state:'desktop_queued', text:'进展怎么样了'}];
  const history = [];
  let submitted, acknowledge;
  request = async (method, route, body) => {
    if (route.endsWith('/bootstrap')) {
      const result = await serveIndex(method, route, body);
      const thread = result.threads.find(t => t.id === 'review');
      thread.backend = 'claude';
      thread.status = 'running';
      return result;
    }
    if (route.startsWith('/workbench/threads/review/items?')) return {items:[...history], followups:[...rows]};
    if (route === '/workbench/command' && body.action === 'turn.steer') {
      submitted = body.args;
      return new Promise(resolve => { acknowledge = () => resolve({result:{accepted:true,deliveredTo:'desktop'}}); });
    }
    return serveIndex(method, route, body);
  };
  window.duplicateQueuePhoneTest = {
    get submitted() { return !!submitted && !!acknowledge; },
    acknowledge() { acknowledge(); },
    receiveQueue() {
      rows.push({id:'new-desktop-row', requestId:submitted.requestId, origin:'desktop',
        state:'desktop_queued', text:submitted.text});
      return KhWorkbench.refreshCurrent();
    },
    deliver() {
      history.push({id:'new-history-row', requestId:submitted.requestId, type:'userMessage',
        text:submitted.text, createdAt:Date.now()});
      // Simulate a stale queue snapshot arriving after the history item.
      return KhWorkbench.refreshCurrent();
    }
  };
  KhWorkbench.reloadIndex().then(() => KhWorkbench.selectThread('review'));
})()
