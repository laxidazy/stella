const assert = require('node:assert/strict');
const { createRequestDialogue } = require('../src/request-dialogue.cjs');
const turn = (user, assistant, extra = {}) => ({
  user,
  assistant,
  turnId: 1,
  sequence: 1,
  interrupted: false,
  ...extra,
});
const cases = [
  ['turn them on', 'Both TVs?', 'turn on both TVs'],
  ['switch the bottom TV input', 'HDMI 1?', 'switch to HDMI 1 on the bottom TV'],
  ['set top TV volume', 'Volume 15?', 'set volume to 15 on the top TV'],
  ['shuffle my Chill playlist', 'Should I shuffle it?', 'shuffle my Chill playlist'],
  [
    'truffle weekend mix',
    'Did you mean shuffle your "Weekend Mix" playlist?',
    'shuffle my Weekend Mix playlist',
  ],
  ['pause it', 'Did you mean the bottom TV?', 'pause bottom TV'],
  ['open YouTube', 'Should I open YouTube on the bottom TV?', 'open YouTube on the bottom TV'],
  [
    'play some music',
    'Would you like me to shuffle your Chill playlist?',
    'shuffle my Chill playlist',
  ],
  ['turn it on', 'Do you want me to turn on the Xbox?', 'turn on the Xbox'],
  ['switch inputs', 'Did you mean HDMI 1 on the bottom TV?', 'switch to HDMI 1 on the bottom TV'],
  ['turn off xbox', 'Should I turn off the Xbox?', 'turn off the Xbox'],
  ['start gaming', 'Should I start gaming?', 'start gaming'],
  [
    'play something',
    'Want me to play a random saved video on the top TV?',
    'play a random video from the saved bin on the top TV',
  ],
  [
    'set the volume',
    'Should I set the volume to 12 on the bottom TV?',
    'set the volume to 12 on the bottom TV',
  ],
  ['pause the music', 'Do you want me to pause the music?', 'pause the music'],
];
for (const [u, q, want] of cases)
  for (const reply of [
    'Yes.',
    'Yeah',
    'yep',
    'sure',
    'go ahead',
    'yes please',
    'correct',
    'that’s right',
    'do it',
    'okay',
  ]) {
    const d = createRequestDialogue();
    assert.equal(
      d.resolve(reply, { turnId: 2, previousTurn: turn(u, q) }).text,
      want,
      q + ' ' + reply,
    );
    assert.equal(d.resolve('Yes', { turnId: 3 }).text, 'Yes');
  }
const [u, q] = cases.find((c) => c[0] === 'open YouTube');
for (const evt of [
  turn(u, q, { interrupted: true }),
  turn(u, q, { completedAt: Date.now() - 99999 }),
  turn(u, 'Should I open YouTube on the bottom TV or top TV?'),
  turn(u, 'Should I turn off the Xbox?'),
  turn("Don't open YouTube", q),
  turn('read me an example', q),
  turn(u, 'Should I open YouTube on the bottom TV and wake Xbox?'),
]) {
  assert.equal(
    createRequestDialogue().resolve('yes', { turnId: 2, previousTurn: evt }).text,
    'yes',
  );
}
for (const reply of [
  'no',
  'never mind',
  'no thanks',
  'nope',
  'yes but wait',
  'turn on the top TV',
]) {
  const d = createRequestDialogue();
  assert.equal(d.resolve(reply, { turnId: 2, previousTurn: turn(u, q) }).text, reply);
  assert.equal(d.resolve('yes', { turnId: 3 }).text, 'yes');
}
const d = createRequestDialogue();
d.observe(turn(u, q));
d.finish(1, { kind: 'command' });
assert.equal(d.resolve('yes', { turnId: 2, previousTurn: turn(u, q) }).text, 'yes');
console.log('Affirmation, rejection, expiry and duplicate checks passed');
require('node:test')('live and typed dispatch', async () => {
  const { createLiveControls } = require('../src/live-controls.cjs');
  const { createStella } = require('../src/stella.cjs');
  const actions = [];
  const execute = async (plan) => {
    actions.push(plan.steps.map((s) => [s.tv, s.action]));
    return { results: plan.steps.map((s) => ({ ...s, ok: true, confirmation: 'confirmed' })) };
  };
  const controls = createLiveControls({
    execute,
    knowledge: { answer: () => null },
    flexible: async () => {
      throw Error('unexpected planner');
    },
  });
  const run = (id, turnId, previousTurn) =>
    controls.run({
      call: { id, name: 'command_center_request', args: { request: 'turn off the xbox' } },
      turnId,
      previousTurn,
      utterance: 'Yes.',
    });
  const response = await run('one', 2, turn(u, q));
  assert.equal(response.kind, 'command', response.reply);
  await run('two', 2, turn(u, q));
  await run('three', 3, turn(u, q));
  assert.deepEqual(actions, [[['bottom', 'youtube']]]);
  const chat = createStella({
    auth: { infer: async () => JSON.stringify({ kind: 'clarify', request: '', reply: q }) },
  });
  try {
    const ask = (text) =>
      chat.chat({ sessionId: 'test-session-01234567890', text, model: 'mock' }, { execute });
    const first = await ask('I want YouTube');
    assert.equal(first.reply, q);
    const second = await ask('yes');
    assert.equal(second.kind, 'command', second.reply);
    assert.deepEqual(actions, [[['bottom', 'youtube']], [['bottom', 'youtube']]]);
    console.log('Mock live and typed dispatch passed');
  } finally {
    chat.close();
  }
});
