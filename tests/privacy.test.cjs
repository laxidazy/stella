const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'),
  os = require('node:os'),
  path = require('node:path');
const { createRemoteAccess } = require('../src/remote-access.cjs');
const { createLiveMemory } = require('../src/stella-live-memory.cjs');
const { createDiagnostics, sanitize } = require('../src/stella-diagnostics.cjs');
const { createActivity } = require('../src/activity.cjs');
const { localUrl } = require('../src/music-assistant.cjs');
const { diagnosticText, sensitive } = require('../src/secret-filter.cjs');

function temp(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stella-privacy-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}
function flag(t, name, val) {
  const before = process.env[name];
  process.env[name] = val;
  t.after(() => {
    if (before === undefined) delete process.env[name];
    else process.env[name] = before;
  });
}

test('Phone access starts disabled, with no listener or certificate', async (t) => {
  const dir = temp(t);
  const remote = createRemoteAccess({ stateDir: dir, bind: 'localhost', ips: () => [] });
  const status = await remote.start();
  assert.equal(status.enabled, false);
  assert.equal(status.listening, false);
  assert.deepEqual(status.urls, []);
  assert.throws(() => remote.newPin());
  await assert.rejects(remote.enable(), /STELLA_REMOTE_BIND/);
  assert.deepEqual(fs.readdirSync(dir), []);
});
test('Live transcripts require opt-in and secrets are not saved', (t) => {
  const file = path.join(temp(t), 'memory.json'),
    store = createLiveMemory({ file });
  const turn = {
    turnId: 1,
    sequence: 1,
    user: 'Hello there',
    assistant: 'Hi!',
    interrupted: false,
  };
  const id = 'a'.repeat(24);
  assert.equal(store.capture(id, turn).saved, false);
  assert.equal(store.status().turnCount, 0);
  store.configure(true);
  assert.equal(store.capture(id, turn).saved, true);
  assert.equal(
    store.capture(id, { ...turn, turnId: 2, user: 'password is a test phrase' }).saved,
    false,
  );
  assert.equal(createLiveMemory({ file }).status().turnCount, 1);
  assert.doesNotMatch(fs.readFileSync(file, 'utf8'), /test phrase/);
});
test('Default diagnostics do not write request text, plans, or activity to disk', (t) => {
  flag(t, 'STELLA_PERSIST_DIAGNOSTICS', '0');
  const dir = temp(t),
    d = createDiagnostics({ file: path.join(dir, 'debug.json') });
  const tr = d.start();
  tr.event('heard', { request: 'example phrase' });
  tr.finish('completed', { reply: 'example phrase' });
  createActivity({ file: path.join(dir, 'activity.json') }).add({ message: 'example phrase' });
  assert.deepEqual(fs.readdirSync(dir), []);
  assert.doesNotMatch(JSON.stringify(d.list()), /example phrase/);
});
test('Opt-in diagnostics scrub keys, headers and network identifiers', (t) => {
  flag(t, 'STELLA_PERSIST_DIAGNOSTICS', '1');
  const file = path.join(temp(t), 'debug.json'),
    d = createDiagnostics({ file });
  const ip = [192, 0, 2, 5].join('.'),
    addr = ['sample', 'example.invalid'].join('@');
  const marker = 'sample-value';
  const tr = d.start();
  tr.event('example', {
    apiKey: marker,
    headers: { test: marker },
    detail: addr + ' ' + ip,
    request: 'password: "' + marker + ' demo"',
  });
  tr.finish();
  const raw = fs.readFileSync(file, 'utf8');
  assert.ok(!raw.includes(marker) && !raw.includes(ip) && !raw.includes(addr));
  assert.deepEqual(sanitize({ api_key: marker, passcode: marker, ok: true }), { ok: true });
  for (const x of [
    'Bearer ' + marker,
    'Cookie: id=' + marker,
    '?access_token=' + marker,
    '{"apiKey":"' + marker + '"}',
  ]) {
    assert.ok(!diagnosticText(x).includes(marker));
    assert.equal(sensitive(x), true);
  }
});
test('Screen fallback does not archive TV images or return OCR text by default', async (t) => {
  flag(t, 'STELLA_AD_DIAGNOSTICS', '0');
  const dir = temp(t);
  const service = require('../src/ad-skip.cjs').createAdSkipper({
    stateDir: dir,
    tvs: { top: 'mock' },
    playbackReader: async () => ({ youtube: true, awake: true, playback: 'playing' }),
    screenReader: async () => ({
      width: 100,
      height: 100,
      blank: false,
      lines: [{ text: 'example label', words: [] }],
    }),
  });
  t.after(() => service.close());
  await service.checkNow();
  assert.equal(service.status().tvs.top.captures, 1);
  assert.ok(!fs.existsSync(path.join(dir, 'ad-diagnostics')));
  assert.doesNotMatch(JSON.stringify(service.status()), /example label/);
});
test('TV menu capture requests cleanup even when the read fails', async () => {
  const calls = [];
  const run = async (args) => {
    calls.push(args);
    if (args[3] === 'cat') throw Error('Unavailable');
    return 'dumped to: temporary file';
  };
  await assert.rejects(require('../src/tv-menu-snapshot.cjs').readMenu(run, 'mock'), /Unavailable/);
  assert.equal(calls.at(-1)[3], 'rm');
  assert.equal(calls.at(-1).at(-1), calls[0].at(-1));
});
test('Network music connections require TLS, local playback still works', () => {
  const host = [192, 168, 1, 2].join('.');
  assert.throws(() => localUrl('http://' + host), /HTTPS/);
  assert.equal(localUrl('https://' + host), 'https://' + host);
  assert.equal(localUrl('http://localhost:8095'), 'http://localhost:8095');
});
