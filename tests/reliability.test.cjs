const assert = require('node:assert/strict'),
  fs = require('fs'),
  path = require('path'),
  os = require('os');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stella-test-'));
process.env.STELLA_STATE_DIR = dir;
const { parseVoice, backgroundFragment } = require('../src/voice.js');
const { createRequestDialogue } = require('../src/request-dialogue.cjs');
const { createLiveControls, planTimeout } = require('../src/live-controls.cjs');
const { createYouTubeSession } = require('../src/youtube-session.cjs');
const { createXbox } = require('../src/xbox.cjs');
const { createLiveMemory } = require('../src/stella-live-memory.cjs');
const { createRetries } = require('../src/session-retry.cjs');
const { createLive } = require('../src/stella-live.js');
async function youtube() {
  const pkg = 'com.amazon.firetv.youtube';
  let t = 100000,
    captures = 0,
    remote = null,
    playing = false,
    hung = false,
    launches = 0,
    restarts = 0,
    kind = 'blank';
  const session = createYouTubeSession({
    tvs: { bottom: 'dummy' },
    launcher: { open: async () => launches++ },
    profiles: { ensure: async () => assert.fail('blind profile selection') },
    now: () => t,
    wait: async (ms) => {
      t += ms;
    },
    remoteStatus: () => remote,
    run: async (args) => {
      if (args.includes('uiautomator'))
        return kind === 'menu'
          ? ['Home', 'Search', 'Subscriptions']
              .map((t) => '<node package="' + pkg + '" text="' + t + '"/>')
              .join('')
          : '';
      if (args.at(-1) === 'window') return 'mCurrentFocus=Window ' + pkg + '/demo';
      if (args.at(-1) === 'media_session')
        return playing
          ? 'package=' +
              pkg +
              '\nactive=true\nPlaybackState {state=3}\nmetadata: size=3, description=Example, null\n'
          : '';
      if (args.at(-1) === 'processes')
        return hung ? '*APP* UID 1 ProcessRecord{test 7:' + pkg + '/u0}\nnotResponding=true' : '';
      if (args.includes('force-stop')) {
        restarts++;
        kind = 'home';
        return '';
      }
      if (args.includes('start')) return '';
      assert.fail('unexpected ' + args.join(' '));
    },
    readScreen: async () => {
      captures++;
      if (kind === 'fail') throw Object.assign(Error(), { code: 'TV_SCREEN_CAPTURE_FAILED' });
      return {
        blank: ['blank', 'menu'].includes(kind),
        lines: (kind === 'home'
          ? ['Search', 'Home', 'Library']
          : kind === 'login'
            ? ['Sign in to YouTube', 'Scan']
            : []
        ).map((text) => ({ text })),
      };
    },
  });
  assert((await session.prepare('bottom', { appOnly: true })).foregroundOnly);
  assert.equal(captures, 2);
  assert.equal(restarts, 0);
  kind = 'menu';
  assert.equal((await session.prepare('bottom')).selectedProfile, false);
  kind = 'fail';
  assert((await session.prepare('bottom', { appOnly: true })).foregroundOnly);
  captures = 0;
  playing = true;
  assert.equal((await session.play('bottom', 'abcdefghijkl'.slice(0, 11))).startupSettled, true);
  assert.equal(captures, 0);
  playing = false;
  remote = { connected: true, playback: 'Playing', playbackAt: t };
  await session.prepare('bottom', { appOnly: true });
  assert.equal(captures, 0);
  t += 9000;
  kind = 'login';
  await assert.rejects(session.prepare('bottom'), /sign-in/);
  kind = 'blank';
  await assert.rejects(session.prepare('bottom'), /profile/);
  assert.equal(restarts, 0);
  kind = 'unknown';
  hung = true;
  await session.prepare('bottom');
  assert.equal(restarts, 1);
  assert.equal(planTimeout({ steps: [{ action: 'youtube', tv: 'bottom' }] }), 120000);
  console.log(
    'YouTube media, fresh/stale remote, blank, failed capture, sign-in and single ANR recovery passed',
  );
}
async function xbox() {
  const file = path.join(dir, 'xbox.json');
  fs.writeFileSync(file, JSON.stringify({ consoleId: 'dummy', apps: [] }));
  for (const mode of ['recover', 'disabled', 'offline', 'stale', 'cancel']) {
    let wakes = 0;
    const controller = new AbortController();
    const xbox = createXbox({
      file,
      auth: { getWebToken: async () => '' },
      wait: async (ms) => {
        if (mode === 'cancel') controller.abort();
      },
      fetcher: async (url) => {
        let value;
        if (url.endsWith('/commands'))
          value =
            (++wakes === 1 && mode !== 'stale') || mode === 'offline'
              ? { status: { errorCode: 'ErrorCallingWNS' } }
              : { opId: 'abc' };
        else if (url.endsWith('/opStatus'))
          value = {
            opStatusList: [
              { opId: 'abc', command: 'WakeUp', operationStatus: 'Succeeded', succeeded: true },
            ],
          };
        else
          value = {
            digitalAssistantRemoteControlEnabled: mode !== 'disabled',
            powerState: mode === 'stale' ? 'Off' : 'On',
          };
        return { ok: true, json: async () => value };
      },
    });
    if (mode === 'recover' || mode === 'stale')
      assert.equal((await xbox.awake(controller.signal)).ready, mode === 'recover');
    else
      await assert.rejects(
        xbox.awake(controller.signal),
        mode === 'cancel' ? /abort/i : mode === 'disabled' ? /disabled/ : /ErrorCallingWNS/,
      );
    assert.equal(wakes, ['offline', 'recover'].includes(mode) ? 2 : 1);
  }
  console.log('Xbox delivery recovery, permission, offline, stale power and cancellation passed');
}
async function dialogue() {
  for (const prefix of ['Open', 'Open up', 'Pull up', 'Bring up', 'Throw', 'Play', 'Put up'])
    assert.deepEqual(parseVoice(prefix + ' YouTube on the bottom TV', 'top'), {
      tv: 'bottom',
      action: 'youtube',
    });
  for (const text of ['and then', 'i was just', 'um', 'uh']) assert(backgroundFragment(text));
  for (const text of ['yes', 'stop', 'bottom TV', 'HDMI 1', 'play music'])
    assert(!backgroundFragment(text));
  assert(!backgroundFragment('i was just', { assistant: 'What should I call this playlist?' }));
  const first = {
    turnId: 1,
    sequence: 1,
    user: 'Switch to HDMI 3.',
    assistant: 'I can switch to HDMI 3, but which TV should I change?',
    interrupted: true,
  };
  for (const answer of ['bottom TV', 'actually the bottom one']) {
    const d = createRequestDialogue();
    d.observe(first);
    assert.deepEqual(parseVoice(d.resolve(answer, { turnId: 2 }).text, 'top'), {
      tv: 'bottom',
      action: 'inputSet',
      url: 'hdmi3',
    });
  }
  const d = createRequestDialogue();
  d.observe({ ...first, user: 'turn it on', assistant: 'Should I turn', interrupted: true });
  assert.equal(
    d.resolve('yes', {
      turnId: 2,
      previousTurn: {
        ...first,
        sequence: 2,
        user: 'turn it on',
        assistant: 'Should I turn on the Xbox?',
        interrupted: false,
      },
    }).text,
    'turn on the Xbox',
  );
  let now = 0;
  const r = createRetries(() => now);
  const row = (tv, action, ok) => ({ tv, action, ok });
  r.record(
    {
      kind: 'command',
      results: [
        row('top', 'powerOn', true),
        row('bottom', 'xboxPowerOn', false),
        row('bottom', 'inputSet', false),
      ],
    },
    { steps: [{ tv: 'bottom', action: 'inputSet', query: 'hdmi3' }] },
    1,
  );
  assert(r.resolve('Try again').reply);
  assert.equal(r.resolve('Retry just the Xbox.').plan.steps[0].action, 'xboxPowerOn');
  assert.equal(r.resolve('Give it another shot').plan.steps[0].query, 'hdmi3');
  assert(r.resolve('retry').reply);
  r.record({ kind: 'command', results: [row('bottom', 'youtube', true)] }, null, 2);
  assert.equal(r.resolve('Actually, do it on the other TV').plan.steps[0].tv, 'top');
  now = 160000;
  assert(r.resolve('other TV').reply);
  const actions = [];
  const live = createLiveControls({
    knowledge: { answer: () => null },
    execute: async (plan) => {
      actions.push(plan.steps);
      return { results: plan.steps.map((x) => ({ ...x, ok: actions.length > 1 })) };
    },
    flexible: async () => {
      throw Error('unexpected model call');
    },
  });
  const run = (n, text, prev) =>
    live.run({
      turnId: n,
      previousTurn: prev,
      utterance: text,
      call: { id: 'call' + n, name: 'command_center_request', args: { request: text } },
    });
  await run(2, 'bottom TV', first);
  await run(3, 'Can you try again?');
  await run(4, 'Try again');
  await run(5, 'and then');
  assert.equal(actions.length, 2);
  assert.equal(actions[0][0].query, 'hdmi3');
  assert.deepEqual(actions[1], actions[0]);
  console.log(
    'Wording, background fragments, interrupted HDMI, one-use targeted retry and duplicate prevention passed',
  );
}
async function memory() {
  const mem = createLiveMemory({ file: path.join(dir, 'history.json') });
  assert.equal(mem.list().enabled, false);
  mem.configure(true);
  const epoch = mem.epoch();
  const id = 'mock-session-123456789';
  const input = { utterance: 'play music', turnId: 1 },
    result = { kind: 'command', reply: 'Started music', execution: { state: 'confirmed' } };
  mem.complete(id, input, result, epoch);
  mem.capture(
    id,
    { turnId: 1, user: 'play music', assistant: 'On it.', sequence: 1, interrupted: false },
    epoch,
  );
  mem.complete(id, input, { ...result, reply: 'duplicate' }, epoch);
  assert.equal(mem.list().sessions[0].turns[0].completion.text, 'Started music');
  mem.clear();
  mem.complete(id, input, result, epoch);
  assert.equal(mem.list().sessionCount, 0);
  mem.configure(false);
  mem.complete(id, input, result, mem.epoch());
  assert.equal(mem.list().sessionCount, 0);
  console.log('Late completion, deduplication and memory opt-out passed');
}
for (const fn of [youtube, xbox, dialogue, memory, client]) require('node:test')(fn.name, fn);
require('node:test').after(() => fs.rmSync(dir, { recursive: true, force: true }));

async function client() {
  let socket,
    finish,
    saved = [],
    sent = [],
    calls = 0,
    events = [];
  class Audio {
    async resume() {}
    async close() {}
  }
  class Socket {
    constructor() {
      socket = this;
      setImmediate(() => this.onmessage({ data: JSON.stringify({ setupComplete: true }) }));
    }
    send(msg) {
      sent.push(JSON.parse(msg));
    }
    close() {}
  }
  const frame = (obj) => socket.onmessage({ data: JSON.stringify(obj) });
  const live = createLive({
    AudioContext: Audio,
    Socket,
    onControl: (r) => events.push(r),
    fetcher: async (url, opts) => {
      const input = JSON.parse(opts.body);
      let data = {};
      if (url.endsWith('/session'))
        data = {
          id: 'abc',
          socket: 'fake',
          token: '',
          maxSessionSeconds: 100,
          controlsEnabled: true,
          memoryEnabled: true,
        };
      if (url.endsWith('/tools')) {
        calls++;
        data = await new Promise((resolve) => (finish = resolve));
      }
      if (url.endsWith('/memory/turn')) saved.push(input.turn);
      return { ok: true, json: async () => data };
    },
  });
  try {
    assert(await live.start({ microphone: false }));
    const answer = (text) =>
      frame({
        serverContent: { outputTranscription: { text, finished: true }, turnComplete: true },
      });
    const tool = (id) =>
      frame({
        toolCall: {
          functionCalls: [
            { id, name: 'command_center_request', args: { request: 'open youtube' } },
          ],
        },
      });
    live.sendText('open youtube');
    await answer('On it.');
    await tool('1');
    await new Promise((r) => setImmediate(r));
    assert.equal(calls, 1);
    const task = { id: 'first', label: 'open youtube', elapsedMs: 10000 };
    assert(!live.progress(task));
    task.elapsedMs = 46000;
    assert(live.progress(task));
    task.elapsedMs = 98000;
    assert(!live.progress(task));
    await answer('Still checking.');
    finish({ kind: 'command', reply: 'Opened.' });
    await new Promise((r) => setImmediate(r));
    await answer('Opened.');
    assert.equal(events.length, 1);
    assert.equal(saved.at(-1).assistant, 'On it.\nStill checking.\nOpened.');
    await frame({ serverContent: { inputTranscription: { text: 'and then', finished: true } } });
    await tool('2');
    await new Promise((r) => setImmediate(r));
    assert.equal(calls, 1);
    await answer('Extra.');
    assert(live.isActive());
    live.sendText('open youtube');
    await tool('3');
    await new Promise((r) => setImmediate(r));
    const finishFirst = finish;
    live.sendText('turn on the Xbox');
    await tool('4');
    await new Promise((r) => setImmediate(r));
    assert.equal(calls, 3);
    finish({ kind: 'command', reply: 'Xbox ready' });
    finishFirst({ kind: 'command', reply: 'YouTube ready' });
    await new Promise((r) => setImmediate(r));
    assert.deepEqual(
      events.map((e) => e.reply),
      ['Opened.', 'Xbox ready', 'YouTube ready'],
    );
    console.log(
      'Simulated client progress cap, transcript breaks, one final result and chatter suppression passed',
    );
  } finally {
    live.end();
  }
}
