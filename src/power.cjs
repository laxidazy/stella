function createPowerControl(
  run,
  tvs,
  { onEvent = () => {}, wait = (ms) => new Promise((r) => setTimeout(r, ms)), now = Date.now } = {},
) {
  async function wake(tv) {
    const serial = tvs[tv];
    if (!serial) throw Error('Unknown TV');
    let failure;
    for (let attempt = 0; attempt < 2; attempt++)
      try {
        let state = 'offline';
        try {
          state = await run(['-s', serial, 'get-state'], 3000);
        } catch (e) {
          if (['AbortError', 'TimeoutError'].includes(e.name)) throw e;
          if (/unauthorized|authenticat/i.test(e.message)) throw e;
        }
        if (attempt || state.trim() !== 'device') {
          await run(['disconnect', serial], 2000).catch((e) => {
            if (['AbortError', 'TimeoutError'].includes(e.name)) throw e;
          });
          await run(['connect', serial], 4000);
          if ((await run(['-s', serial, 'get-state'], 3000)).trim() !== 'device')
            throw Error('TV control connection is offline');
        }
        // WAKEUP is idempotent; never retry the POWER toggle or an unrelated action.
        await run(['-s', serial, 'shell', 'input', 'keyevent', '224'], 5000);
        return { message: 'Wake command sent', wakeAttempts: attempt + 1 };
      } catch (e) {
        if (['AbortError', 'TimeoutError'].includes(e.name)) throw e;
        failure = e;
        if (/unauthorized|authenticat/i.test(e.message)) break;
        if (!attempt)
          onEvent({
            tv,
            stage: 'power_wake_retry',
            attempt: 2,
            reason: 'Wake did not complete; reconnecting before one safe wake retry.',
          });
      }
    const label = tv === 'top' ? 'Top' : 'Bottom',
      auth = /unauthorized|authenticat/i.test(failure?.message || '');
    const error = Error(
      auth
        ? `${label} TV needs ADB debugging authorization. Accept its debugging prompt, then retry.`
        : `${label} TV did not respond to the wake request at ${serial.split(':')[0]}. This attempt has ended. Turn it on with its remote once, then retry; if needed, check its Wi-Fi/IP address and ADB debugging.`,
    );
    error.code = auth ? 'TV_AUTHORIZATION_REQUIRED' : 'TV_WAKE_FAILED';
    error.cause = failure;
    throw error;
  }
  async function ensureAwake(tv, { signal } = {}) {
    signal?.throwIfAborted();
    const detail = await wake(tv),
      deadline = now() + 15000;
    for (let i = 0; i < 25 && now() < deadline; i++) {
      signal?.throwIfAborted();
      if (
        /mWakefulness=Awake/.test(
          await run(
            ['-s', tvs[tv], 'shell', 'dumpsys', 'power'],
            Math.max(1, Math.min(4000, deadline - now())),
          ),
        )
      )
        return { ...detail, powerVerified: true, message: 'TV is awake.' };
      await wait(Math.min(600, Math.max(0, deadline - now())));
    }
    signal?.throwIfAborted();
    throw Object.assign(
      Error('TV wake was sent, but the TV did not become awake. Dependent actions were not run.'),
      { code: 'TV_WAKE_FAILED' },
    );
  }
  return { wake, ensureAwake };
}
module.exports = { createPowerControl };
