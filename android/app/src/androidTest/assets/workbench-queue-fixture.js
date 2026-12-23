// Only replace the computer responses. Rendering, attachment upload, local outbox,
// disclosure, gallery and history reconciliation run in the installed WebView.
(() => {
  const serveIndex = request;
  const rows = [];
  const files = new Map();
  const sent = [];
  const text = '请核对这两张图片的先后顺序，并保留说明中的每一行。\n'.repeat(4) + '最后一项：检查右下角日期。';
  let queued;
  let acknowledge;
  function makePicture(name, width, height, color) {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = color;
    ctx.fillRect(0, 0, width, height);
    ctx.fillStyle = '#ffffff';
    ctx.lineWidth = 12;
    ctx.strokeRect(10, 10, width - 20, height - 20);
    ctx.fillRect(width - 64, height / 2 - 26, 52, 52);
    const dataUrl = canvas.toDataURL('image/png');
    return new File([Uint8Array.from(atob(dataUrl.split(',')[1]), ch => ch.charCodeAt(0))], name, {type:'image/png'});
  }
  request = async (method, route, body) => {
    if (route === '/workbench/attachments') {
      const file = {name:body.name, path:'fixture/' + body.name, mimeType:'image/png', kind:'image'};
      files.set(body.name, body.dataUrl);
      return file;
    }
    if (route === '/workbench/command' && body.action === 'followup.enqueue') {
      queued = {id:body.args.requestId, text:body.args.text, state:'desktop_queued', attachments:body.args.attachments.map(a=>({name:a.name,mimeType:a.mimeType}))};
      return new Promise(resolve => { acknowledge = () => { rows.push(queued); resolve({result:{queued:true,item:queued}}); }; });
    }
    if (route.startsWith('/workbench/image?')) {
      const ref = new URLSearchParams(route.split('?')[1]).get('ref');
      const dataUrl = files.get(ref);
      return {dataUrl, mimeType:'image/png', bytes:atob(dataUrl.split(',')[1]).length};
    }
    if (route.startsWith('/workbench/threads/review/items?')) return {items:[...sent],followups:[...rows]};
    return serveIndex(method,route,body);
  };
  window.queuePhoneTest = {
    text, files,
    lightboxProblems() {
      const issues = [];
      const box = element => element.getBoundingClientRect();
      const inside = (inner, outer) => inner.left >= outer.left - 1 && inner.top >= outer.top - 1 &&
        inner.right <= outer.right + 1 && inner.bottom <= outer.bottom + 1;
      const image = document.querySelector('.wb-lb-img');
      const scroll = document.querySelector('.wb-lb-scroll');
      const bar = document.querySelector('.wb-lb-bar');
      if (!image?.naturalWidth || !scroll || !bar) return ['图片或工具栏尚未显示'];
      const frame = {left:0,top:0,right:innerWidth,bottom:innerHeight};
      const picture = box(image);
      if (!inside(box(scroll),frame) || !inside(picture,box(scroll))) issues.push('完整图片超出手机预览区');
      const scale = Math.min(scroll.clientWidth / image.naturalWidth, scroll.clientHeight / image.naturalHeight, 1);
      if (Math.abs(picture.width - scale * image.naturalWidth) > 2 ||
          Math.abs(picture.height - scale * image.naturalHeight) > 2) issues.push('图片未按预览区等比适应');
      if (!inside(box(bar),frame)) issues.push('工具栏超出屏幕');
      const controls = [...bar.querySelectorAll('.wb-lb-tools button')];
      if (controls.length !== 5) issues.push('缺少预览操作');
      const meta = [...bar.querySelectorAll('.wb-lb-meta span')];
      const cy = e => box(e).top + box(e).height / 2;
      for (const el of [...controls,...meta]) {
        if (!el.getClientRects().length) {
          if (!(innerWidth <= 340 && meta.length === 3 && el === meta[1])) issues.push('控件隐藏：' + el.textContent);
          continue;
        }
        if (!inside(box(el),box(bar)) || Math.abs(cy(el)-cy(bar)) > 2) issues.push('控件溢出或换行：' + el.textContent);
        // A flex row can stay on one line even as its narrow text stacks one glyph per line.
        for (const node of el.childNodes) {
          if (node.nodeType !== Node.TEXT_NODE || !node.textContent.trim()) continue;
          const range = document.createRange();
          range.selectNodeContents(node);
          const lines = [...range.getClientRects()].filter(rect => rect.width && rect.height);
          if (lines.length !== 1 || !inside(lines[0],box(el))) issues.push('文本被挤压：' + node.textContent);
        }
      }
      return issues;
    },
    attach() {
      const dt = new DataTransfer();
      dt.items.add(makePicture('封面.png', 1600, 900, '#285c99'));
      dt.items.add(makePicture('细节.png', 900, 1600, '#bb7035'));
      const upload = document.getElementById('wb-attach-input');
      upload.files = dt.files;
      upload.dispatchEvent(new Event('change', {bubbles:true}));
      const input = document.getElementById('wb-composer-input');
      input.value = text;
      input.dispatchEvent(new Event('input',{bubbles:true}));
    },
    get canAcknowledge() { return !!acknowledge; },
    acknowledge() { acknowledge(); },
    deliver() {
      rows.length = 0;
      sent.push({id:'echo',requestId:queued.id,createdAt:Date.now(),order:1,type:'userMessage',text,images:[...files.values()]});
      return KhWorkbench.refreshCurrent();
    },
    receiveRemoteQueue() {
      const attachments = [...files.keys()].map(name => ({name, mimeType:'image/png'}));
      const imageRefs = attachments.map(({name},index) => ({
        ref:name, name, index, mimeType:'image/png', bytes:atob(files.get(name).split(',')[1]).length
      }));
      rows.push({id:'from-computer',state:'desktop_queued',text:'还请核对两份原图。',attachments,imageRefs});
      return KhWorkbench.refreshCurrent();
    }
  };
  KhWorkbench.selectThread('review');
})()
