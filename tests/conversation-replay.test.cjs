const assert = require('node:assert/strict'),
  fs = require('node:fs'),
  path = require('node:path'),
  os = require('node:os');
const { parseVoice } = require('../src/voice.js'),
  { localPlan } = require('../src/live-controls.cjs'),
  { parseMusicRequest } = require('../src/music-commands.js');
const parse = (t) => parseVoice(t, 'top');
for (const t of [
  'Pull up the Xbox on the bottom TV.',
  'Open Xbox on the bottom TV.',
  'Open up the Xbox.',
]) {
  const steps = localPlan(parse(t)).steps;
  assert.deepEqual(
    steps.map((s) => [s.tv, s.action, s.query]),
    [
      ['bottom', 'powerOn', ''],
      ['bottom', 'xboxPowerOn', ''],
      ['bottom', 'inputSet', 'hdmi1'],
    ],
  );
}
assert.throws(() => parse("Don't open the Xbox"));
assert.throws(() => parse('Open Xbox on the top TV'));
assert.equal(parse('Open up GTA on Xbox').url, 'gta');
assert.equal(parse('Turn on the Xbox').showXbox, undefined);
for (const verb of ['Open up', 'Pull up', 'Bring up', 'Put up'])
  assert.deepEqual(parse(verb + ' YouTube on the bottom TV.'), {
    tv: 'bottom',
    action: 'appOpen',
    url: 'youtube',
  });
for (const bin of ['ben', 'band', 'bin'])
  assert.deepEqual(parse('Play video from the saved ' + bin + ' on the top TV.'), {
    tv: 'top',
    action: 'savedRandom',
  });
assert.equal(parseMusicRequest('A Shuffle Weekend Mix').shuffle, true);
assert.equal(parseMusicRequest('Stop the music. Stop the music.').action, 'stop');
assert.ok(!parseMusicRequest('Do not shuffle Weekend Mix'));
async function check(action, end, expected) {
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stella-mock-'));
  fs.writeFileSync(
    path.join(stateDir, 'music.json'),
    JSON.stringify({ enabled: true, url: 'http://localhost:8095', playerId: 'mock' }),
  );
  let reads = 0,
    calls = 0;
  const music = require('../src/music.cjs').createMusic({
    stateDir,
    env: { STELLA_MUSIC_ASSISTANT_TOKEN: 'mock' },
    adapterFactory: () => ({
      command: async () => {
        calls++;
      },
      snapshot: async () => ({
        player: { player_id: 'mock' },
        queue: { state: ++reads <= 2 ? 'playing' : end },
      }),
    }),
  });
  try {
    const r = await music.execute({ action });
    assert.equal(calls, 1);
    assert.equal(r.results[0].confirmation, expected);
  } finally {
    music.close();
    fs.unlinkSync(path.join(stateDir, 'music.json'));
    fs.rmdirSync(stateDir);
  }
}
(async () => {
  await check('stop', 'idle', 'confirmed');
  await check('pause', 'paused', 'confirmed');
  await check('stop', 'unknown', 'requested');
  console.log('Conversation replay and delayed music checks passed');
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
