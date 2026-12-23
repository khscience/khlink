const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const workbenchSrc = fs.readFileSync(path.join(__dirname, '..', 'src', 'workbench.js'), 'utf8');

test('workbench.js renders Computer Use acceptAlways approval decision and dynamic permission choices', () => {
  assert.match(workbenchSrc, /data-decision="acceptAlways"/);
  assert.match(workbenchSrc, /ap\.request\?\.allowAlways === true/);
  assert.match(workbenchSrc, /ap\.request\?\.acceptLabel \|\| '允许一次'/);
  assert.match(workbenchSrc, /Array\.isArray\(q\.choices\)/);
  assert.match(workbenchSrc, /data-action="answer-waiting-choice"/);
});
