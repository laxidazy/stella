const net = require('node:net');
function probeAddress(address) {
  return new Promise((resolve) => {
    const [host, port] = address.split(':');
    const socket = net.createConnection({ host, port: Number(port) });
    let done = false;
    const finish = (value) => {
      if (done) return;
      done = true;
      socket.destroy();
      resolve(value);
    };
    socket.setTimeout(1200, () => finish(false));
    socket.once('connect', () => finish(true));
    socket.once('error', () => finish(false));
  });
}
function createConnections({
  run,
  tvs,
  activity,
  onEvent = () => {},
  probe = probeAddress,
  now = Date.now,
  idleMs = 90000,
}) {
  const locks = new Map();
  const states = Object.fromEntries(
    Object.keys(tvs).map((tv) => [
      tv,
      { state: 'unknown', message: 'Waiting for connection check.', failures: 0, nextRetryAt: 0 },
    ]),
  );
  function report(tv, state, message) {
    const old = states[tv];
    if (old.state !== state)
      activity?.add({ tv, action: 'connection', source: 'connection', outcome: state, message });
    Object.assign(old, { state, message, checkedAt: now() });
    onEvent({ tv, state, message });
  }
  async function ensureRaw(tv, { background = false, force = false, signal } = {}) {
    signal?.throwIfAborted();
    if (!Object.hasOwn(tvs, tv)) throw Error('Unknown TV');
    const serial = tvs[tv],
      status = states[tv];
    if (background && !force && now() < status.nextRetryAt) {
      const e = Error(status.message);
      e.connectionState = status.state;
      throw e;
    }
    let raw = '';
    try {
      raw = await run(['-s', serial, 'get-state'], 4000);
    } catch (e) {
      if (['AbortError', 'TimeoutError'].includes(e.name)) throw e;
      raw = e.message;
    }
    signal?.throwIfAborted();
    if (raw.trim() === 'device') {
      status.failures = 0;
      status.nextRetryAt = 0;
      report(tv, 'connected', 'Control connection is ready.');
      return { ...status };
    }
    if (!/unauthorized|authenticat/i.test(raw)) {
      report(tv, 'reconnecting', 'Reconnecting the TV control connection…');
      try {
        await run(['disconnect', serial], 4000).catch((e) => {
          if (['AbortError', 'TimeoutError'].includes(e.name)) throw e;
        });
        signal?.throwIfAborted();
        raw += '\n' + (await run(['connect', serial], 5000));
        signal?.throwIfAborted();
        raw += '\n' + (await run(['-s', serial, 'get-state'], 4000));
        if (raw.trim().split(/\r?\n/).at(-1) === 'device') {
          status.failures = 0;
          status.nextRetryAt = 0;
          report(tv, 'connected', 'Control connection restored.');
          return { ...status };
        }
      } catch (e) {
        if (['AbortError', 'TimeoutError'].includes(e.name)) throw e;
        raw += '\n' + e.message;
      }
    }
    let state, message;
    if (/unauthorized|authenticat/i.test(raw)) {
      state = 'authorization';
      message = 'Authorize this computer in the TV’s ADB debugging prompt. Then choose Reconnect.';
    } else if (!(await probe(serial))) {
      state = 'unreachable';
      message =
        'TV is unreachable. It may be in deep sleep or off Wi-Fi. Turn it on with its remote and confirm its network address.';
    } else {
      state = 'offline';
      message =
        'TV is reachable, but its control connection is offline. Check ADB debugging and choose Reconnect.';
    }
    status.failures++;
    status.nextRetryAt = now() + Math.min(300000, 30000 * 2 ** Math.min(status.failures - 1, 4));
    report(tv, state, message);
    const error = Error(message);
    error.connectionState = state;
    throw error;
  }
  function ensure(tv, options = {}) {
    const previous = locks.get(tv) || Promise.resolve();
    const job = previous.catch(() => {}).then(() => ensureRaw(tv, options));
    locks.set(tv, job);
    return job.finally(() => {
      if (locks.get(tv) === job) locks.delete(tv);
    });
  }
  async function preflight(targets, { signal, onProgress = () => {} } = {}) {
    const results = [];
    for (const tv of [...new Set(targets)]) {
      if (!Object.hasOwn(tvs, tv)) throw Error('Unknown TV');
      signal?.throwIfAborted();
      const idle = !states[tv].lastCommandAt || now() - states[tv].lastCommandAt >= idleMs;
      const detail =
        'Checking ' +
        (tv === 'top' ? 'top' : 'bottom') +
        ' TV' +
        (idle ? ' after idle time.' : '.');
      onProgress({ stage: 'checking', detail });
      const result = await ensure(tv, { signal });
      signal?.throwIfAborted();
      states[tv].lastCommandAt = now();
      results.push({ tv, idle, ...result });
    }
    return results;
  }
  return { ensure, preflight, status: (tv) => ({ ...states[tv] }) };
}
module.exports = { createConnections };
