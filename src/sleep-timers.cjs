const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { STATE, load, write } = require('./storage.cjs');
function createSleepTimers({
  command,
  activity,
  file = path.join(STATE, 'sleep-timers.json'),
  now = Date.now,
}) {
  const controllers = new Map();
  let timers = load(file, []),
    busy = false;
  if (!Array.isArray(timers)) throw Error('Invalid timer file.');
  for (const timer of timers)
    if (['running', 'queued'].includes(timer.state)) {
      timer.state = 'failed';
      timer.error = 'Server restarted during power-down; verify TV state.';
    }
  const persist = () => write(file, timers.slice(-100));
  const targets = (tv) => {
    if (!['top', 'bottom', 'both'].includes(tv)) throw Error('Choose a TV.');
    return tv === 'both' ? ['top', 'bottom'] : [tv];
  };
  function schedule(tv, minutes) {
    const selected = targets(tv);
    if (!Number.isInteger(minutes) || minutes < 1 || minutes > 1440)
      throw Error('Use a sleep timer from 1 to 1440 minutes.');
    for (const old of timers)
      if (selected.includes(old.tv) && ['pending', 'queued'].includes(old.state)) {
        old.state = 'canceled';
        controllers.get(old.id)?.abort(new DOMException('Sleep timer replaced.', 'AbortError'));
      }
    const created = selected.map((tv) => ({
      id: randomUUID(),
      tv,
      dueAt: now() + minutes * 60000,
      state: 'pending',
    }));
    timers.push(...created);
    timers = timers.slice(-100);
    persist();
    for (const timer of created)
      activity.add({
        tv: timer.tv,
        action: 'sleepTimer',
        source: 'timer',
        outcome: 'scheduled',
        message: 'Power down in ' + minutes + ' minutes.',
      });
    return { message: 'Sleep timer set for ' + minutes + ' minutes.', timers: created };
  }
  function cancel(tv, id) {
    const selected = targets(tv);
    let count = 0;
    for (const t of timers)
      if (
        ['pending', 'queued'].includes(t.state) &&
        selected.includes(t.tv) &&
        (!id || t.id === id)
      ) {
        t.state = 'canceled';
        controllers
          .get(t.id)
          ?.abort(new DOMException('Sleep timer canceled before power-down.', 'AbortError'));
        count++;
        activity.add({
          tv: t.tv,
          action: 'sleepTimer',
          source: 'timer',
          outcome: 'canceled',
          message: 'Sleep timer canceled.',
        });
      }
    persist();
    return {
      message: count
        ? 'Sleep timer canceled.'
        : timers.some(
              (t) => t.state === 'running' && selected.includes(t.tv) && (!id || t.id === id),
            )
          ? 'Power-down was already dispatched; canceling cannot undo it.'
          : 'No pending sleep timer for that selection.',
    };
  }
  async function tick() {
    if (busy) return;
    busy = true;
    try {
      for (const timer of timers.filter((t) => t.state === 'pending' && t.dueAt <= now())) {
        if (timer.state !== 'pending') continue;
        const controller = new AbortController();
        controllers.set(timer.id, controller);
        timer.state = 'queued';
        persist();
        try {
          await command(timer.tv, 'powerDown', undefined, undefined, {
            source: 'timer',
            externalSignal: controller.signal,
            onSend: () => {
              controller.signal.throwIfAborted();
              timer.state = 'running';
              persist();
            },
          });
          timer.state = 'completed';
          timer.finishedAt = now();
        } catch (e) {
          timer.state = e.name === 'AbortError' ? 'canceled' : 'failed';
          timer.error = e.message;
          activity.add({
            tv: timer.tv,
            action: 'sleepTimer',
            source: 'timer',
            outcome: timer.state,
            message: e.message,
          });
        }
        controllers.delete(timer.id);
        persist();
      }
    } finally {
      busy = false;
    }
  }
  return {
    schedule,
    cancel,
    tick,
    list: () =>
      structuredClone(
        timers.filter((t) => ['pending', 'queued', 'running', 'failed'].includes(t.state)),
      ),
    active: () => timers.some((t) => ['pending', 'queued', 'running'].includes(t.state)),
  };
}
module.exports = { createSleepTimers };
