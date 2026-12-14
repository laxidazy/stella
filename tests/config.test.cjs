const test = require('node:test'),
  assert = require('node:assert/strict');
const fs = require('node:fs'),
  os = require('node:os'),
  path = require('node:path');
const { readHostConfig } = require('../src/host-config.cjs');
const { compileNodes } = require('../src/plan-scheduler.cjs');
test('A fresh checkout has no implicit TV addresses', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stella-config-'));
  t.after(() => fs.rmdirSync(dir));
  const read = (env) => readHostConfig({ file: path.join(dir, 'unconfigured.json'), env });
  assert.throws(() => read({}), /STELLA_TOP_TV/);
  assert.throws(() => read({ STELLA_TOP_TV: 'invalid', STELLA_BOTTOM_TV: 'invalid' }), /IPv4/);
});
test('Xbox and screen wake in parallel before switching inputs', () => {
  const nodes = compileNodes([
    { tv: 'bottom', action: 'powerOn' },
    { tv: 'bottom', action: 'xboxPowerOn' },
    { tv: 'bottom', action: 'inputSet', query: 'hdmi1' },
  ]);
  assert.deepEqual(
    nodes.map((n) => n.deps),
    [[], [], [0, 1]],
  );
});
test('Dashboard resources are present', () => {
  const src = path.join(__dirname, '../src');
  const html = fs.readFileSync(path.join(src, 'index.html'), 'utf8');
  const files = [...html.matchAll(/(?:src|href)="\/([\w.-]+\.(?:js|css))"/g)];
  assert.ok(files.length > 5);
  for (const [, f] of files) assert.ok(fs.existsSync(path.join(src, f)), f);
});
