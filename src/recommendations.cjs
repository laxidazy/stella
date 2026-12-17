const fs = require('node:fs'),
  path = require('node:path');
const { execFile } = require('node:child_process');
const delay = (ms) => new Promise((r) => setTimeout(r, ms));
const normalize = (s) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9 ]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
function inspectHomeMenu(screen) {
  const lines = screen.lines.filter(
    (l) =>
      l.words?.length &&
      l.words.every(
        (w) => w.x >= 0 && w.x + w.width < screen.width * 0.27 && w.y < screen.height * 0.55,
      ),
  );
  const labels = new Set(
    lines
      .map((l) => normalize(l.text))
      .filter((t) => ['search', 'shorts', 'subscriptions', 'library'].includes(t)),
  );
  if (labels.size < 2) return null;
  const homes = lines.filter((l) => normalize(l.text) === 'home');
  if (!homes.length) return null;
  const points = homes.map((l) => ({
    x: Math.round(
      (Math.min(...l.words.map((w) => w.x)) + Math.max(...l.words.map((w) => w.x + w.width))) / 2,
    ),
    y: Math.round(
      (Math.min(...l.words.map((w) => w.y)) + Math.max(...l.words.map((w) => w.y + w.height))) / 2,
    ),
  }));
  if (points.some((p) => Math.abs(p.x - points[0].x) > 10 || Math.abs(p.y - points[0].y) > 10))
    throw Error('Could not uniquely verify the YouTube Home menu item.');
  const point = points[0];
  return point.x > 0 && point.y > 0 && point.y < screen.height ? point : null;
}
const loading = (screen) =>
  screen.blank ||
  !(screen.lines || []).some((l) => !['search', 'youtube'].includes(normalize(l.text)));
function inspectFeed(screen) {
  const heading = screen.lines.find((l) => normalize(l.text) === 'recommended');
  if (!heading) return null;
  const y = Math.min(...heading.words.map((w) => w.y));
  const expanded = screen.lines.some(
    (l) => normalize(l.text) === 'home' && l.words.some((w) => w.x < screen.width * 0.25),
  );
  const candidates = [];
  if (y < screen.height * 0.35 && !expanded) {
    for (let i = 0; i < 2; i++) {
      const left = screen.width * (0.078 + i * 0.394),
        right = left + screen.width * 0.38;
      const words = screen.lines
        .flatMap((l) => l.words)
        .filter(
          (w) =>
            w.x >= left &&
            w.x + w.width < right + 10 &&
            w.y > screen.height * 0.62 &&
            w.y < screen.height * 0.72,
        );
      const title = words
        .map((w) => w.text)
        .join(' ')
        .trim();
      const sponsored = screen.lines.some((l) =>
        l.words.some(
          (w) =>
            /^sponsored[·•:]?$/i.test(w.text) &&
            w.x >= left &&
            w.x < right &&
            w.y > screen.height * 0.6 &&
            w.y < screen.height * 0.8,
        ),
      );
      if (title) candidates.push({ position: i + 1, title, sponsored });
    }
  }
  return { y, expanded, candidates };
}
function choose(query, candidates, randomInt = require('node:crypto').randomInt) {
  if (query === 'random') return randomInt(1, 11);
  if (/^(?:[1-9]|10)$/.test(query)) return Number(query);
  const terms = normalize(query)
    .split(' ')
    .filter(
      (w) =>
        w.length > 2 &&
        !['the', 'that', 'video', 'recommended', 'recommendation', 'about'].includes(w),
    );
  if (!terms.length)
    throw Error('Say first, second, third, fourth, fifth, or words from a visible video title.');
  const matches = candidates.filter(
    (c) => !c.sponsored && terms.every((t) => normalize(c.title).includes(t)),
  );
  if (matches.length !== 1)
    throw Error(
      matches.length
        ? 'More than one recommendation matches. Say its position.'
        : 'That title is not among the fully visible recommendations. Say the video position or more exact title words.',
    );
  return matches[0].position;
}
function createRecommendations(run, tvs, options = {}) {
  const wait = options.wait || delay;
  const launcher =
    options.launcher || require('./youtube-launch.cjs').createYouTubeLauncher(run, tvs);
  const profiles =
    options.profiles || require('./youtube-profile.cjs').createProfileSelector(run, tvs);
  const dir = require('./storage.cjs').STATE;
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const busy = new Set();
  async function screen(tv) {
    if (options.readScreen) return options.readScreen(tv);
    const serial = tvs[tv],
      file = path.join(dir, 'recommended-' + tv + '.png');
    try {
      await require('./tv-screen-capture.cjs').captureScreen(run, serial, file, {
        onEvent: (event) => options.onEvent?.(tv, event),
      });
      return await require('./screen-reader.cjs').readScreen(file);
    } finally {
      try {
        fs.unlinkSync(file);
      } catch {}
    }
  }
  const session = require('./youtube-session.cjs').createYouTubeSession({
    run,
    tvs,
    launcher,
    profiles,
    readScreen: screen,
    wait,
    remoteStatus: options.remoteStatus,
    onEvent: options.onEvent,
  });
  async function home(tv) {
    const serial = tvs[tv];
    if (!serial) throw Error('Unknown TV');
    await launcher.open(tv);
    for (let n = 0; n < 12; n++) {
      const focus = await run(['-s', serial, 'shell', 'dumpsys', 'window']);
      if (!/mCurrentFocus[^\n]*com\.amazon\.firetv\.youtube/.test(focus))
        throw Error('YouTube is not in the foreground. Open YouTube Home and try again.');
      const current = await screen(tv),
        feed = inspectFeed(current);
      // Back can reveal a sidebar for Shorts or Subscriptions without returning Home.
      // Activate Home by its fresh label instead of backing out of YouTube again.
      const menu = inspectHomeMenu(current);
      if (menu) {
        await run(['-s', serial, 'shell', 'input', 'tap', String(menu.x), String(menu.y)]);
        await wait(1000);
        continue;
      }
      if (feed) {
        if (feed.y > current.height * 0.55) {
          await run(['-s', serial, 'shell', 'input', 'keyevent', 'KEYCODE_DPAD_DOWN']);
          await wait(1000);
          continue;
        }
        // Move to the first card, then the Home sidebar; right returns to that first card.
        for (let i = 0; i < 12; i++) {
          await run(['-s', serial, 'shell', 'input', 'keyevent', 'KEYCODE_DPAD_LEFT']);
          await wait(250);
        }
        await wait(700);
        const side = await screen(tv);
        if (!inspectHomeMenu(side))
          throw Error('Could not verify the YouTube Home sidebar. No video was selected.');
        await run(['-s', serial, 'shell', 'input', 'keyevent', 'KEYCODE_DPAD_RIGHT']);
        await wait(700);
        // Closing the sidebar can animate or restore the hero area before the row settles.
        for (let attempt = 0; attempt < 4; attempt++) {
          const first = await screen(tv),
            verified = inspectFeed(first);
          if (verified && !verified.expanded && verified.y < first.height * 0.35) return verified;
          if (verified && !verified.expanded && verified.y > first.height * 0.55) {
            await run(['-s', serial, 'shell', 'input', 'keyevent', 'KEYCODE_DPAD_DOWN']);
          }
          await wait(1000);
        }
        throw Error(
          'YouTube did not settle on the Recommended row after closing its menu. No video was selected. Please retry.',
        );
      }
      if (await profiles.ensure(tv, screen, current)) continue;
      // Profile activation and Home loading can show skeletons or only the logo.
      // Give them time to finish; Back would cancel loading or reopen the picker.
      if (loading(current)) {
        await wait(1000);
        continue;
      }
      await run(['-s', serial, 'shell', 'input', 'keyevent', 'KEYCODE_BACK']);
      await wait(1600);
    }
    throw Error('Could not reach YouTube Recommended. Open YouTube Home and try again.');
  }
  async function act(tv, query = null) {
    if (busy.has(tv)) throw Error('A recommendation request is already running.');
    busy.add(tv);
    try {
      const feed = await home(tv);
      if (query === null)
        return {
          message:
            'Your YouTube Recommended row is ready. ' +
            feed.candidates
              .filter((c) => !c.sponsored)
              .map((c) => `${c.position}: ${c.title}`)
              .join(' · '),
        };
      const first = choose(query, feed.candidates, options.randomInt),
        positions =
          query === 'random'
            ? [
                ...Array.from({ length: 11 - first }, (_, i) => first + i),
                ...Array.from({ length: first - 1 }, (_, i) => first - 1 - i),
              ]
            : [first];
      let currentPosition = 1;
      for (const position of positions) {
        if (feed.candidates.find((c) => c.position === position)?.sponsored) {
          if (query === 'random') continue;
          throw Error('That position is sponsored. Choose another recommended video.');
        }
        const direction = position > currentPosition ? 'KEYCODE_DPAD_RIGHT' : 'KEYCODE_DPAD_LEFT';
        for (let i = 0; i < Math.abs(position - currentPosition); i++) {
          await run(['-s', tvs[tv], 'shell', 'input', 'keyevent', direction]);
          await wait(350);
        }
        currentPosition = position;
        await wait(600);
        // Only activate positions in the verified Home Recommended row, never a banner.
        const final = await screen(tv),
          finalFeed = inspectFeed(final);
        if (!finalFeed || finalFeed.expanded || finalFeed.y > final.height * 0.35)
          throw Error('Could not verify the recommendation selection. No video was opened.');
        // YouTube anchors the focused card in the left full-card column as the row scrolls.
        const selected = finalFeed.candidates.find((c) => c.position === 1);
        if (!selected)
          throw Error('Could not read the selected recommendation. No video was opened.');
        if (selected.sponsored) {
          if (query === 'random') continue;
          throw Error('The selected recommendation is sponsored. Please ask for another video.');
        }
        await run(['-s', tvs[tv], 'shell', 'input', 'keyevent', 'KEYCODE_DPAD_CENTER']);
        return {
          message: `Selected recommended video ${position}: ${selected.title}`,
          expectedVideo: { title: selected.title, partialTitle: true },
        };
      }
      throw Error(
        'Could not find a readable, non-sponsored video among the first ten recommendations. No video was opened.',
      );
    } finally {
      busy.delete(tv);
    }
  }
  async function ensureProfile(tv) {
    if (busy.has(tv)) throw Error('A YouTube request is already running.');
    busy.add(tv);
    try {
      return await profiles.ensure(tv, screen);
    } finally {
      busy.delete(tv);
    }
  }
  async function open(tv) {
    if (busy.has(tv)) throw Error('A YouTube request is already running.');
    busy.add(tv);
    try {
      const ready = await session.prepare(tv, { appOnly: true });
      if (ready.foregroundOnly)
        return {
          message: 'YouTube is open. Profile and playback are unverified.',
          startupSettled: false,
          foregroundOnly: true,
        };
      return {
        message: ready.selectedProfile
          ? 'Opened YouTube with the configured profile'
          : 'Opened YouTube',
        startupSettled: true,
      };
    } finally {
      busy.delete(tv);
    }
  }
  async function playVideo(tv, id, expected) {
    if (busy.has(tv)) throw Error('A YouTube request is already running.');
    busy.add(tv);
    try {
      return await session.play(tv, id, expected);
    } finally {
      busy.delete(tv);
    }
  }
  return {
    act,
    open,
    playVideo,
    ensureProfile,
    readScreen: screen,
    isBusy: (tv) => (tv ? busy.has(tv) : busy.size > 0),
  };
}
module.exports = { inspectFeed, inspectHomeMenu, choose, createRecommendations };
