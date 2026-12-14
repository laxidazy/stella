const { requireSession, inspectPicker } = require('./youtube-profile.cjs');
const normalize = (s) =>
  String(s || '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
function validateQuery(query) {
  if (
    typeof query !== 'string' ||
    !query.trim() ||
    query.trim().length > 160 ||
    /[^\x20-\x7e]|%s/.test(query)
  )
    throw Error('Use a YouTube search of 1–160 English keyboard characters.');
  return query.trim();
}
const quote = (s) => "'" + s.replace(/'/g, "'\\''") + "'";
function point(screen, label, region = () => true) {
  const matches = (screen.lines || []).filter(
    (l) => normalize(l.text) === normalize(label) && l.words?.length && region(l),
  );
  if (!matches.length) return null;
  const points = matches.map((l) => ({
    x: Math.round(
      (Math.min(...l.words.map((w) => w.x)) + Math.max(...l.words.map((w) => w.x + w.width))) / 2,
    ),
    y: Math.round(
      (Math.min(...l.words.map((w) => w.y)) + Math.max(...l.words.map((w) => w.y + w.height))) / 2,
    ),
  }));
  if (points.some((p) => Math.abs(p.x - points[0].x) > 12 || Math.abs(p.y - points[0].y) > 12))
    return null;
  return points.every((p) => p.x > 0 && p.y > 0 && p.x < screen.width && p.y < screen.height)
    ? points[0]
    : null;
}
function keyboard(screen) {
  const region = (l) =>
    l.words.every((w) => w.y < screen.height * 0.6 && w.x > screen.width * 0.32);
  const clear = point(screen, 'CLEAR', region),
    space = point(screen, 'SPACE', region),
    search = point(screen, 'SEARCH', region);
  return clear && space && search ? { clear, search } : null;
}
function queryShown(screen, query) {
  return (screen.lines || []).some(
    (l) =>
      normalize(l.text) === normalize(query) &&
      l.words?.length &&
      l.words.every(
        (w) =>
          w.y < screen.height * 0.16 &&
          w.x > screen.width * 0.05 &&
          w.x + w.width < screen.width * 0.85,
      ),
  );
}
function inspectSearch(screen, query) {
  if (!queryShown(screen, query)) return null;
  const lines = screen.lines || [],
    wanted = normalize(query),
    headers = lines.filter((l) => /^(?:search results|results) for /.test(normalize(l.text)));
  if (
    headers.length &&
    !headers.some(
      (l) =>
        normalize(l.text) === 'search results for ' + wanted ||
        normalize(l.text) === 'results for ' + wanted,
    )
  )
    return null;
  const empty = lines.some((l) =>
    /\b(?:no results|no matches|nothing found|couldn t find|no videos found)\b/.test(
      normalize(l.text),
    ),
  );
  const cards = lines.some(
    (l) => /\b(?:subscribers|views|videos)\b/.test(normalize(l.text)) || /^@/.test(l.text.trim()),
  );
  if (!headers.length && !empty && (!cards || keyboard(screen))) return null;
  return { query, empty };
}
function createYouTubeSearch({
  run,
  tvs,
  open,
  home,
  ensureProfile,
  readScreen,
  wait = (ms) => new Promise((r) => setTimeout(r, ms)),
} = {}) {
  async function search(tv, query, { signal } = {}) {
    query = validateQuery(query);
    const serial = tvs[tv];
    if (!serial) throw Error('Unknown TV');
    signal?.throwIfAborted();
    await open(tv);
    const focus = async () => {
      signal?.throwIfAborted();
      const text = await run(['-s', serial, 'shell', 'dumpsys', 'window']);
      if (!/mCurrentFocus[^\n]*com\.amazon\.firetv\.youtube\//.test(text))
        throw Error('YouTube left the foreground. Search entry was stopped.');
    };
    let profileRecovered = false;
    const read = async () => {
      await focus();
      let s = await readScreen(tv);
      signal?.throwIfAborted();
      requireSession(s);
      if (inspectPicker(s)) {
        if (!ensureProfile || profileRecovered)
          throw Error(
            'YouTube is showing its profile picker. Select your profile, then search again.',
          );
        profileRecovered = true;
        await ensureProfile(tv);
        await focus();
        s = await readScreen(tv);
        requireSession(s);
        if (inspectPicker(s))
          throw Error('YouTube returned to its profile picker. Select your profile, then retry.');
      }
      return s;
    };
    const tap = async (p) => {
      await focus();
      await run(['-s', serial, 'shell', 'input', 'tap', String(p.x), String(p.y)]);
      await wait(500);
    };
    let screen = await read(),
      keys = keyboard(screen);
    const remoteKey = async (key) => {
      await focus();
      await run(['-s', serial, 'shell', 'input', 'keyevent', key]);
      await wait(300);
    };
    const headerPoint = (s) =>
      point(s, 'Search', (l) =>
        l.words.every(
          (w) => w.y < s.height * 0.17 && w.x > s.width * 0.06 && w.x + w.width < s.width * 0.55,
        ),
      );
    const selected = (s, label) =>
      !!point({ ...s, lines: s.lines.filter((l) => l.controlFocused) }, label, (l) =>
        l.words.every((w) => w.x > s.width * 0.32 && w.y < s.height * 0.6),
      );
    const remoteButton = async (label) => {
      if (!keyboard(screen)) throw Error('YouTube search keyboard is not verified.');
      if (!['SPACE', 'CLEAR', 'SEARCH'].some((x) => selected(screen, x))) {
        const topLetter = screen.lines.some(
          (l) =>
            l.controlFocused &&
            /^[A-G]$/.test(l.text.trim()) &&
            l.words.every((w) => w.x > screen.width * 0.32 && w.y < screen.height * 0.25),
        );
        if (!topLetter)
          throw Error('Could not verify YouTube keyboard focus. No option was activated.');
        for (let i = 0; i < 4; i++) await remoteKey('KEYCODE_DPAD_DOWN');
        screen = await read();
        if (!keyboard(screen)) throw Error('YouTube search keyboard changed.');
      }
      const order = ['SPACE', 'CLEAR', 'SEARCH'],
        from = order.findIndex((x) => selected(screen, x)),
        to = order.indexOf(label);
      if (from < 0 || to < 0) throw Error('Could not verify YouTube keyboard button focus.');
      for (let i = 0; i < Math.abs(to - from); i++)
        await remoteKey(to > from ? 'KEYCODE_DPAD_RIGHT' : 'KEYCODE_DPAD_LEFT');
      if (from !== to) screen = await read();
      if (!keyboard(screen) || !selected(screen, label))
        throw Error('YouTube did not focus the requested search button.');
      await remoteKey('KEYCODE_DPAD_CENTER');
      screen = await read();
      return keyboard(screen);
    };
    if (screen.remoteNavigation && !keys) {
      for (let back = 0; back < 3 && !headerPoint(screen) && !keys; back++) {
        await remoteKey('KEYCODE_BACK');
        screen = await read();
        keys = keyboard(screen);
      }
      if (!keys && headerPoint(screen)) {
        let verified = false;
        for (let up = 0; up < 5; up++) {
          if (
            point(
              { ...screen, lines: screen.lines.filter((l) => l.controlFocused) },
              'Search',
              (l) =>
                l.words.every(
                  (w) =>
                    w.y < screen.height * 0.17 &&
                    w.x > screen.width * 0.06 &&
                    w.x + w.width < screen.width * 0.55,
                ),
            )
          ) {
            verified = true;
            break;
          }
          if (!headerPoint(screen)) break;
          await remoteKey('KEYCODE_DPAD_UP');
          screen = await read();
        }
        if (!verified)
          throw Error('Could not verify focus on YouTube Search. No option was activated.');
        await remoteKey('KEYCODE_DPAD_CENTER');
        screen = await read();
        keys = keyboard(screen);
      }
      if (!keys) throw Error('YouTube did not open its verified remote search keyboard.');
    }
    if (
      !keys &&
      (screen.lines || []).some((l) => /^(?:search results|results) for /.test(normalize(l.text)))
    ) {
      await run(['-s', serial, 'shell', 'input', 'keyevent', 'KEYCODE_BACK']);
      await wait(500);
      screen = await read();
      keys = keyboard(screen);
    }
    if (!keys) {
      const left = (l) => l.words.every((w) => w.x < screen.width * 0.27),
        item = point(screen, 'Search', left),
        homeItem = point(screen, 'Home', left);
      if (item && homeItem) {
        await tap(item);
        screen = await read();
        keys = keyboard(screen);
        if (!keys)
          throw Error(
            'YouTube did not open its keyboard after the verified Search selection. Close and reopen YouTube, then retry. No video was selected.',
          );
      }
    }
    if (!keys) {
      // Recent YouTube Home layouts expose a search field above the feed.
      // Use its fresh label directly rather than navigating the recommendation row.
      const header = point(screen, 'Search', (l) =>
        l.words.every(
          (w) =>
            w.y < screen.height * 0.17 &&
            w.x > screen.width * 0.06 &&
            w.x + w.width < screen.width * 0.55,
        ),
      );
      if (header) {
        await tap(header);
        screen = await read();
        keys = keyboard(screen);
      }
    }
    if (!keys) {
      if (!home)
        throw Error('Could not verify the YouTube search keyboard. No text or video was selected.');
      await home(tv);
      await focus();
      await run(['-s', serial, 'shell', 'input', 'keyevent', 'KEYCODE_DPAD_LEFT']);
      await wait(500);
      screen = await read();
      const left = (l) => l.words.every((w) => w.x < screen.width * 0.27),
        searchItem = point(screen, 'Search', left),
        homeItem = point(screen, 'Home', left);
      if (!searchItem || !homeItem)
        throw Error('Could not verify YouTube’s Search menu. No unverified option was activated.');
      await tap(searchItem);
      screen = await read();
      keys = keyboard(screen);
    }
    if (!keys)
      throw Error('The YouTube search keyboard did not open. No text or video was selected.');
    if (screen.remoteNavigation) {
      keys = await remoteButton('CLEAR');
      if (!keys) throw Error('YouTube search keyboard closed before text entry.');
    } else await tap(keys.clear);
    await focus();
    // Quote the Android-shell argument; user text never becomes shell syntax.
    await run(['-s', serial, 'shell', 'input', 'text', quote(query.replace(/ /g, '%s'))]);
    let typed = false;
    for (let attempt = 0; attempt < 4; attempt++) {
      await wait(700);
      screen = await read();
      keys = keyboard(screen);
      if (keys && queryShown(screen, query)) {
        typed = true;
        break;
      }
    }
    if (!typed)
      throw Error(
        'The full search text could not be verified in YouTube. Search was not submitted and no video was selected.',
      );
    // Activate only the freshly verified SEARCH button, never a result card.
    if (screen.remoteNavigation) await remoteButton('SEARCH');
    else await tap(keys.search);
    for (let attempt = 0; attempt < 4; attempt++) {
      await wait(700);
      screen = await read();
      const observed = inspectSearch(screen, query);
      if (observed && !keyboard(screen))
        return {
          searchVerified: true,
          searchQuery: query,
          empty: observed.empty,
          message: observed.empty
            ? 'YouTube searched for “' + query + '” but showed no results.'
            : 'YouTube search for “' + query + '” is open. No video was selected.',
        };
    }
    return {
      searchVerified: false,
      searchQuery: query,
      message:
        'Entered YouTube search for “' +
        query +
        '”, but its results screen could not be confirmed. No video was selected and the search was not repeated.',
    };
  }
  return { search };
}
module.exports = { createYouTubeSearch, inspectSearch, validateQuery, keyboard, queryShown };
