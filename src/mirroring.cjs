const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
function selectedText(xml) {
  return [...xml.matchAll(/<node\b[^>]*>/g)]
    .filter((m) => /\bselected="true"/.test(m[0]))
    .map((m) => /\btext="([^"]*)"/.exec(m[0])?.[1] || '')
    .filter(Boolean);
}
function createMirroring(run, serial, { cast } = {}) {
  let busy = false;
  const openCast = cast || require('./cast-selector.cjs').createCastSelector().open;
  async function selected() {
    await delay(900);
    return selectedText(await require('./tv-menu-snapshot.cjs').readMenu(run, serial));
  }
  async function start(tv) {
    if (tv !== 'bottom') throw Error('The mirroring routine is configured for the Bottom TV only.');
    if (busy) throw Error('A mirroring request is already running.');
    busy = true;
    try {
      try {
        await run(['-s', serial, 'get-state']);
      } catch {
        await run(['connect', serial]);
        await run(['-s', serial, 'get-state']);
      }
      await run(['-s', serial, 'shell', 'am', 'start', '-a', 'android.settings.SETTINGS']);
      await delay(3000);
      await run([
        '-s',
        serial,
        'shell',
        'input',
        'keyevent',
        'KEYCODE_DPAD_DOWN',
        'KEYCODE_DPAD_DOWN',
        'KEYCODE_DPAD_DOWN',
        'KEYCODE_DPAD_CENTER',
      ]);
      await delay(1000);
      const first = await selected();
      if (!first.includes('Picture Settings'))
        throw Error(
          'TV settings are not at the expected Display & Sounds menu. No mirroring option was activated.',
        );
      await run([
        '-s',
        serial,
        'shell',
        'input',
        'keyevent',
        ...Array(6).fill('KEYCODE_DPAD_DOWN'),
      ]);
      const current = await selected();
      if (!current.includes('Enable Display Mirroring'))
        throw Error(
          'The TV menu layout changed. Please open Enable Display Mirroring with the remote.',
        );
      // Entering Miracast can drop ADB immediately, including its command response.
      try {
        await run(['-s', serial, 'shell', 'input', 'keyevent', 'KEYCODE_DPAD_CENTER']);
      } catch {}
      return require('./cast-selector.cjs').castResult('bottom', await openCast());
    } catch (e) {
      await openCast().catch(() => {});
      throw e;
    } finally {
      busy = false;
    }
  }
  async function stop() {
    return require('./cast-selector.cjs').castResult('bottom', await openCast(), { stop: true });
  }
  return { start, stop };
}
module.exports = { createMirroring, selectedText };
