const KEYS = {
  hdmi1: 'KEYCODE_TV_INPUT_HDMI_1',
  hdmi2: 'KEYCODE_TV_INPUT_HDMI_2',
  hdmi3: 'KEYCODE_TV_INPUT_HDMI_3',
  av: 'KEYCODE_TV_INPUT_COMPOSITE_1',
  home: 'KEYCODE_HOME',
};
const LABELS = {
  hdmi1: 'HDMI 1',
  hdmi2: 'HDMI 2',
  hdmi3: 'HDMI 3',
  av: 'AV',
  home: 'Fire TV Home',
};
function discover(dump) {
  const ids = [
    ...new Set(
      [...dump.matchAll(/\b(com\.mediatek\.[A-Za-z0-9_.]+\/\.[A-Za-z0-9_.]+\/HW\d+)/g)].map(
        (m) => m[1],
      ),
    ),
  ];
  const result = {};
  for (const match of dump.matchAll(
    /TvInputHardwareInfo\s*\{id=(\d+),\s*type=9,[^}\n]*hdmi_port=(\d+)/g,
  )) {
    const id = ids.find((id) => /hdmi/i.test(id) && id.endsWith('/HW' + match[1]));
    if (id && Number(match[2]) <= 3) result['hdmi' + match[2]] = id;
  }
  const av = ids.find((id) => /composite/i.test(id));
  if (av) result.av = av;
  return result;
}
const activeIds = (dump) => [...dump.matchAll(/^\s+inputId:\s*(\S+)/gm)].map((m) => m[1]);
function focusedWindow(dump) {
  // Prefer the actual current window; a background/resumed app can be stale.
  return (
    /^\s*mCurrentFocus\s*=([^\n]*)/m.exec(dump)?.[1] ||
    /^\s*mFocusedWindow\s*=([^\n]*)/m.exec(dump)?.[1] ||
    ''
  );
}
function matchesInput(input, focus, dump, map) {
  const window = focusedWindow(focus);
  if (input === 'home') return /com\.amazon\.(?:firelauncher|tv\.launcher)\//.test(window);
  const ids = [...new Set(activeIds(dump))];
  return /PassthroughPlayerActivity/.test(window) && ids.length === 1 && ids[0] === map[input];
}
function createInputControl(
  run,
  tvs,
  wait = (ms) => new Promise((r) => setTimeout(r, ms)),
  { now = Date.now, verifyTimeoutMs = 20000 } = {},
) {
  function target(tv, input) {
    if (!Object.hasOwn(KEYS, input))
      throw Error('Choose HDMI 1, HDMI 2, HDMI 3, AV, or Fire TV Home.');
    const serial = tvs[tv];
    if (!serial) throw Error('Unknown TV');
    return serial;
  }
  async function verify(tv, input, { signal, map } = {}) {
    const serial = target(tv, input);
    signal?.throwIfAborted();
    map =
      map ||
      (input === 'home'
        ? {}
        : discover(await run(['-s', serial, 'shell', 'dumpsys', 'tv_input'], 4000)));
    if (input !== 'home' && !map[input]) throw Error('That input was not found on this TV.');
    const started = now(),
      deadline = started + verifyTimeoutMs;
    let attempts = 0,
      last;
    // Cold starts can update the window and active TV-input session separately.
    // Wait for both to agree, without replaying the input-switch key.
    while (attempts < 25 && now() < deadline) {
      signal?.throwIfAborted();
      await wait(Math.min(800, Math.max(0, deadline - now())));
      signal?.throwIfAborted();
      if (now() >= deadline) break;
      attempts++;
      try {
        const read = (service) =>
          run(
            ['-s', serial, 'shell', 'dumpsys', service],
            Math.max(1, Math.min(4000, deadline - now())),
          );
        const focus = await read('window');
        signal?.throwIfAborted();
        if (now() >= deadline) break;
        const dump = input === 'home' ? '' : await read('tv_input');
        signal?.throwIfAborted();
        last = {
          focusedWindow: focusedWindow(focus),
          activeInputIds: [...new Set(activeIds(dump))],
        };
        if (now() < deadline && matchesInput(input, focus, dump, map))
          return {
            message: 'Switched to ' + LABELS[input],
            inputVerified: true,
            verification: {
              expectedInput: input,
              activeInputId: map[input] || null,
              attempts,
              elapsedMs: now() - started,
            },
          };
      } catch (e) {
        signal?.throwIfAborted();
        if (
          ['AbortError', 'TimeoutError'].includes(e.name) ||
          /unauthorized|authenticat/i.test(e.message)
        )
          throw e;
        last = { readError: e.message };
      }
    }
    const error = Error(
      'Input switch was requested, but the TV did not confirm ' + LABELS[input] + '.',
    );
    error.code = 'TV_INPUT_UNVERIFIED';
    error.verification = { expectedInput: input, attempts, elapsedMs: now() - started, ...last };
    throw error;
  }
  async function set(tv, input, { signal } = {}) {
    const serial = target(tv, input);
    signal?.throwIfAborted();
    await require('./power.cjs').createPowerControl(run, tvs, { wait }).ensureAwake(tv, { signal });
    const map =
      input === 'home' ? {} : discover(await run(['-s', serial, 'shell', 'dumpsys', 'tv_input']));
    if (input !== 'home' && !map[input]) throw Error('That input was not found on this TV.');
    signal?.throwIfAborted();
    await run(['-s', serial, 'shell', 'input', 'keyevent', KEYS[input]]);
    return verify(tv, input, { signal, map });
  }
  return { set, verify };
}
module.exports = { discover, activeIds, focusedWindow, matchesInput, createInputControl };
