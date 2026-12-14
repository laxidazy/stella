const { currentVideo } = require('./saved-bin.cjs');
const clean = (s) => s.toLowerCase().replace(/\s+/g, ' ').trim();
function options(screen) {
  if (!screen.lines.some((l) => /^quality for current video$/i.test(l.text.trim()))) return null;
  const rows = screen.lines
    .filter((l) => l.words?.some((w) => w.x > screen.width * 0.6))
    .map((l) => ({
      text: l.text.trim(),
      focused: l.focused === true,
      y: Math.min(...l.words.map((w) => w.y)),
    }));
  const auto = rows.find((l) => /^auto(?:\s*[·•]\s*\d{3,4}p.*)?$/i.test(l.text));
  const resolutions = rows
    .map((l) => ({ ...l, match: /^(\d{3,4})p(\d{2,3})?(?:\s+(HDR))?$/i.exec(l.text) }))
    .filter((l) => l.match)
    .sort((a, b) => a.y - b.y);
  if (!auto || !resolutions.length || resolutions[0].y < auto.y)
    throw Error('Could not read the available YouTube quality choices.');
  const best = [...resolutions].sort(
    (a, b) =>
      Number(b.match[1]) - Number(a.match[1]) || Number(b.match[2] || 0) - Number(a.match[2] || 0),
  )[0];
  if (best !== resolutions[0])
    throw Error('YouTube quality choices use an unexpected order. No setting was changed.');
  const focused = rows.find(
    (l) => l.focused && (/^auto/i.test(l.text) || /^\d{3,4}p/.test(l.text)),
  );
  return {
    label: best.text,
    focused: !!best.focused,
    direction: focused ? (focused.y < best.y ? '20' : '19') : null,
  };
}
const settings = (s) =>
  s.lines.some((l) => clean(l.text) === 'settings') &&
  s.lines.some((l) => clean(l.text) === 'quality');
function createQualityControl({ run, tvs, readScreen }) {
  const busy = new Set();
  async function settled(tv, predicate) {
    let screen;
    for (let i = 0; i < 3; i++) {
      await new Promise((r) => setTimeout(r, 800));
      screen = await readScreen(tv);
      if (predicate(screen)) return screen;
    }
    return screen;
  }
  async function max(tv) {
    if (busy.has(tv)) throw Error('A quality request is already running.');
    busy.add(tv);
    try {
      const serial = tvs[tv];
      if (!serial) throw Error('Unknown TV');
      const focus = await run(['-s', serial, 'shell', 'dumpsys', 'window']);
      if (!/mCurrentFocus[^\n]*com\.amazon\.firetv\.youtube\//.test(focus))
        throw Error('Open a YouTube video first, then request maximum quality.');
      currentVideo(await run(['-s', serial, 'shell', 'dumpsys', 'media_session']));
      let screen = await readScreen(tv),
        choice = options(screen);
      if (!choice) {
        if (!settings(screen)) {
          // On the verified player layout, right navigation stops at the Settings gear.
          await run(
            [
              '-s',
              serial,
              'shell',
              'input keyevent 19; for i in 1 2 3 4 5 6 7 8 9 10; do input keyevent 22; sleep 0.15; done; input keyevent 23',
            ],
            90000,
          );
          screen = await settled(tv, settings);
          if (!settings(screen))
            throw Error(
              'Could not open YouTube playback settings. Try again after any ad finishes.',
            );
        }
        await run(
          [
            '-s',
            serial,
            'shell',
            'input keyevent 19 19 19 19 19 19 19 19 19 19; sleep 0.4; input keyevent 23',
          ],
          45000,
        );
        screen = await settled(tv, (s) =>
          s.lines.some((l) => /^quality for current video$/i.test(l.text.trim())),
        );
        choice = options(screen);
        if (!choice)
          throw Error('Could not verify the video Quality menu. No quality was selected.');
      }
      // Read the actual highlighted row instead of assuming where focus landed.
      for (let i = 0; !choice.focused && i < 10; i++) {
        if (!choice.direction)
          throw Error('Could not verify the highlighted quality option. No quality was selected.');
        await run(['-s', serial, 'shell', 'input', 'keyevent', choice.direction]);
        await new Promise((r) => setTimeout(r, 800));
        choice = options(await readScreen(tv));
        if (!choice) throw Error('YouTube left the quality menu before selection.');
      }
      if (!choice.focused) throw Error('Could not focus the highest available quality.');
      await run(['-s', serial, 'shell', 'input', 'keyevent', '23']);
      const after = await settled(tv, settings);
      if (!settings(after) || !after.lines.some((l) => clean(l.text) === clean(choice.label)))
        throw Error('Could not confirm the selected quality. Check YouTube Quality on the TV.');
      await run(['-s', serial, 'shell', 'input', 'keyevent', '4']);
      return { message: 'YouTube maximum available quality selected: ' + choice.label };
    } finally {
      busy.delete(tv);
    }
  }
  return { max, isBusy: (tv) => (tv ? busy.has(tv) : busy.size > 0) };
}
module.exports = { options, settings, createQualityControl };
