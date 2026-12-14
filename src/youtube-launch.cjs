const isYouTube = (focus) => /mCurrentFocus[^\n]*com\.amazon\.firetv\.youtube\//.test(focus);
function createYouTubeLauncher(run, tvs, wait = (ms) => new Promise((r) => setTimeout(r, ms))) {
  async function open(tv) {
    const serial = tvs[tv];
    if (!serial) throw Error('Unknown TV');
    await require('./power.cjs').createPowerControl(run, tvs).wake(tv);
    const focus = await run(['-s', serial, 'shell', 'dumpsys', 'window']);
    if (isYouTube(focus)) return { launched: false };
    if (!isYouTube(focus)) {
      // Home dismisses Fire TV's rotating-image screensaver without toggling power.
      await run(['-s', serial, 'shell', 'input', 'keyevent', '3']);
      await wait(700);
    }
    for (let attempt = 0; attempt < 3; attempt++) {
      await run([
        '-s',
        serial,
        'shell',
        'monkey',
        '-p',
        'com.amazon.firetv.youtube',
        '-c',
        'android.intent.category.LAUNCHER',
        '1',
      ]);
      await wait(2000);
      if (isYouTube(await run(['-s', serial, 'shell', 'dumpsys', 'window']))) {
        await wait(1000);
        return { launched: true };
      }
    }
    throw Error('YouTube did not become active after waking the TV. Please retry.');
  }
  return { open };
}
module.exports = { createYouTubeLauncher, isYouTube };
