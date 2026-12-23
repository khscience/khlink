const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const srcDir = path.join(__dirname, '..', 'src');
const workbenchJs = fs.readFileSync(path.join(srcDir, 'workbench.js'), 'utf8');
const workbenchCss = fs.readFileSync(path.join(srcDir, 'workbench.css'), 'utf8');
const desktopConversationJs = fs.readFileSync(path.join(srcDir, 'desktop-conversation.js'), 'utf8');
const mobileJs = fs.readFileSync(path.join(__dirname, '..', '..', 'android', 'app', 'src', 'main', 'assets', 'workbench', 'mobile.js'), 'utf8');

test('workbench.css disables browser scroll anchoring on message streams to prevent jitter', () => {
  const streamBlock = workbenchCss.match(/\.wb-stream\s*\{[^}]+\}/);
  const splitBlock = workbenchCss.match(/\.wb-split-col-stream\s*\{[^}]+\}/);
  assert.ok(streamBlock && /overflow-anchor:\s*none;/.test(streamBlock[0]), '.wb-stream must set overflow-anchor: none');
  assert.ok(splitBlock && /overflow-anchor:\s*none;/.test(splitBlock[0]), '.wb-split-col-stream must set overflow-anchor: none');
});

test('workbench.js guards live streaming, reveal, and stage updates against touch/pointer hold and upward wheel', () => {
  assert.match(workbenchJs, /function isStreamHeld\(\)/);
  assert.match(workbenchJs, /function shouldAutoFollowReader\(reader\)/);
  assert.match(workbenchJs, /function unpinReader\(reader\)/);

  // patchLiveStreamBubble must not override an unpinned or held stream with isNearBottom()
  const patchFn = workbenchJs.slice(
    workbenchJs.indexOf('function patchLiveStreamBubble('),
    workbenchJs.indexOf('// ---- Filtering & Attention Helpers ----'),
  );
  assert.match(patchFn, /const stick = shouldAutoFollowReader\(streamEl\);/);
  assert.match(patchFn, /else if \(held && streamEl\)\s*\{\s*unpinReader\(streamEl\);/);
  assert.doesNotMatch(patchFn, /state\.streamStickBottom \|\| isNearBottom\(streamEl\)/);

  // renderStageBody must pause on streamTouchHolding and use shouldAutoFollowReader
  const stageBodyFn = workbenchJs.slice(
    workbenchJs.indexOf('function renderStageBody('),
    workbenchJs.indexOf('function renderEmptyStage('),
  );
  assert.match(stageBodyFn, /if \(stagePointerDown \|\| streamTouchHolding\)/);
  assert.match(stageBodyFn, /shouldAutoFollowReader\(stream\)/);
  assert.doesNotMatch(stageBodyFn, /state\.streamStickBottom \|\| isNearBottom\(stream\)/);

  // upward wheel immediately unpins the stream
  assert.match(workbenchJs, /if \(e\.deltaY < 0\)\s*\{\s*readerScrollUpUntil\.set\(reader/);
  assert.match(workbenchJs, /unpinReader\(reader\);/);
});

test('desktop-conversation.js treats touch anywhere inside reader as unpinning follow', () => {
  assert.match(desktopConversationJs, /event\.pointerType === 'touch'\s*\|\|\s*\(event\.target === reader/);
});

test('mobile.js pauses page auto-scroll during active finger hold on stream', () => {
  assert.match(mobileJs, /let mobileStreamTouchHolding = false;/);
  assert.match(mobileJs, /const follow = !holding && !mobileUnpinnedStreams\.has\(oldStream\) && atReplyEnd\(oldStream\);/);
});
