// Wait for profile restoration before a deep link; inspect delayed picker handoffs.
const { inspectPicker, isHome, requireSession } = require('./youtube-profile.cjs');
const { mediaStatus } = require('./live-status.cjs'),
  { matchesVideo } = require('./command-results.cjs');
const PKG = 'com.amazon.firetv.youtube',
  waitDefault = (ms) => new Promise((r) => setTimeout(r, ms));
const hasTitle = (state) =>
  state.title && state.title !== 'null, null' && !/^null(?:, null)*$/.test(state.title);
const isSearchEditor = (screen) =>
  ['space', 'clear', 'search'].every((label) =>
    (screen.lines || []).some(
      (l) =>
        l.text.trim().toLowerCase() === label &&
        l.words?.length &&
        l.words.every((w) => w.x > screen.width * 0.32 && w.y < screen.height * 0.6),
    ),
  );
const isSearchResults = (screen) => {
  const normalize = (s) =>
    s
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, ' ')
      .trim();
  const headings = (screen.lines || []).filter(
    (l) =>
      /^search results for /i.test(l.text.trim()) &&
      l.words?.length &&
      l.words.every((w) => w.y < screen.height * 0.65),
  );
  return headings.some((h) =>
    (screen.lines || []).some(
      (l) =>
        normalize(l.text) === normalize(h.text.replace(/^search results for /i, '')) &&
        l.words?.length &&
        l.words.every((w) => w.y < screen.height * 0.16),
    ),
  );
};
function createYouTubeSession({
  run,
  tvs,
  launcher,
  profiles,
  readScreen,
  remoteStatus = () => null,
  wait = waitDefault,
  now = Date.now,
  onEvent = () => {},
}) {
  const emit = (tv, stage, message) => onEvent(tv, { stage, outcome: stage, message });
  async function focus(tv) {
    const dump = await run(['-s', tvs[tv], 'shell', 'dumpsys', 'window']);
    if (!/mCurrentFocus[^\n]*com\.amazon\.firetv\.youtube\//.test(dump))
      throw Error(
        'YouTube left the foreground. No profile or video was activated on another screen.',
      );
  }
  const playback = async (tv) =>
    mediaStatus(await run(['-s', tvs[tv], 'shell', 'dumpsys', 'media_session']), PKG);
  // A remote heartbeat alone cannot establish that a profile or video is ready.
  function remotePlaying(tv) {
    const r = remoteStatus(tv);
    return r?.connected && now() - r.playbackAt < 6000 && /^(playing|paused)$/i.test(r.playback);
  }
  // Read only YouTube menu labels. Never retain the UI dump or infer a profile focus.
  async function menu(tv) {
    let xml;
    try {
      xml = await run(['-s', tvs[tv], 'shell', 'uiautomator', 'dump', '/dev/tty'], 4500);
    } catch (err) {
      if (err.name === 'AbortError') throw err;
      return null;
    }
    const lines = [];
    for (const node of String(xml).match(/<node\b[^>]*>/g) || []) {
      if (!node.includes('package="' + PKG + '"')) continue;
      for (const [, text] of node.matchAll(/(?:content-desc|text)="([^"]{1,80})"/g)) {
        if (
          /^(home|search|recommended|subscriptions|shorts|library|sign in to youtube|scan|sign in|use your phone|add account|watch as guest|who.s watching\?)$/i.test(
            text,
          )
        )
          lines.push({ text, words: [] });
      }
    }
    const screen = { lines, remoteNavigation: true };
    requireSession(screen);
    if (lines.some((l) => /^(add account|watch as guest|who.s watching)/i.test(l.text)))
      return null;
    if (!isHome(screen)) return null;
    await focus(tv);
    emit(tv, 'menu_ready', 'YouTube Home identified from accessible menu labels.');
    return screen;
  }
  async function inspect(tv) {
    try {
      const screen = await readScreen(tv);
      if (screen.blank) {
        emit(
          tv,
          'screen_blank',
          'Blank frame. Checking the foreground and playback independently.',
        );
        return menu(tv);
      }
      requireSession(screen);
      return screen;
    } catch (e) {
      if (e.code !== 'TV_SCREEN_CAPTURE_FAILED' && !/Could not read the TV screen/.test(e.message))
        throw e;
      emit(tv, 'screen_unavailable', 'Screen capture unavailable. Checking app and media state.');
      return menu(tv);
    }
  }
  async function ready(tv, { appOnly = false } = {}) {
    const deadline = now() + 95000;
    let stable = 0,
      lastKind = '',
      selected = false,
      misses = 0,
      restarted = false;
    for (let attempt = 0; attempt < 32 && now() < deadline; attempt++) {
      await focus(tv);
      const state = await playback(tv);
      const media = ['playing', 'paused'].includes(state.playback) && hasTitle(state);
      let kind = media ? 'player:' + state.title : '';
      if (!kind && remotePlaying(tv) && !selected) kind = 'remote';
      if (!kind) {
        const screen = misses >= 2 && attempt % 5 !== 0 ? null : await inspect(tv);
        if (screen && inspectPicker(screen)) {
          await profiles.ensure(tv, readScreen, screen);
          selected = true;
          stable = 0;
          lastKind = '';
          misses = 0;
          emit(tv, 'profile_selected', 'Selected the verified saved profile.');
          continue;
        }
        kind = isHome(screen)
          ? 'home'
          : screen && (isSearchEditor(screen) || isSearchResults(screen))
            ? 'search'
            : '';
        if (!screen) {
          misses++;
          if (appOnly && misses >= 2) {
            await focus(tv);
            emit(tv, 'foreground_only', 'YouTube is open. The profile could not be verified.');
            return { selectedProfile: selected, foregroundOnly: true };
          }
        } else misses = 0;
      }
      stable = kind && kind === lastKind ? stable + 1 : kind ? 1 : 0;
      lastKind = kind;
      if (stable >= 2) {
        emit(tv, 'session_ready', 'YouTube startup confirmed by ' + kind.split(':')[0] + '.');
        return { selectedProfile: selected };
      }
      if (!kind && attempt >= 2 && !restarted && attempt % 3 === 2) {
        const dump = await run(['-s', tvs[tv], 'shell', 'dumpsys', 'activity', 'processes']);
        // Only a current process-level ANR is evidence of a hang. Never restart on a blank image.
        const hung = dump
          .split(/(?=\*APP\* UID)/)
          .some(
            (b) =>
              /^\*APP\* UID[^\n]*:com\.amazon\.firetv\.youtube\//.test(b) &&
              /\bnotResponding=true\b/.test(b),
          );
        if (
          hung &&
          !remotePlaying(tv) &&
          state.playback !== 'playing' &&
          state.playback !== 'paused'
        ) {
          await focus(tv);
          restarted = true;
          emit(tv, 'anr_restart', 'Android reports YouTube is not responding. Reopening once.');
          await run(['-s', tvs[tv], 'shell', 'am', 'force-stop', PKG]);
          await launcher.open(tv);
          misses = 0;
          continue;
        }
      }
      await wait(kind ? 650 : 1500);
    }
    throw Error(
      'YouTube is open but startup or profile selection could not be verified. Check the TV for a profile or sign-in prompt. No video link was sent.',
    );
  }
  async function prepare(tv, options) {
    await launcher.open(tv);
    return ready(tv, options);
  }
  async function play(tv, id, expected = {}) {
    if (!/^[A-Za-z0-9_-]{11}$/.test(id || '')) throw Error('Paste a YouTube video link');
    await prepare(tv);
    let resumed = 0,
      sentAt,
      deadline,
      stable = 0;
    const send = async () => {
      await focus(tv);
      await run([
        '-s',
        tvs[tv],
        'shell',
        'am',
        'start',
        '-a',
        'android.intent.action.VIEW',
        '-d',
        'https://www.youtube.com/watch?v=' + id,
        '-p',
        PKG,
      ]);
      sentAt = now();
      deadline = sentAt + 30000;
      stable = 0;
      emit(tv, 'video_sent', 'Sent the requested video after YouTube startup settled.');
    };
    await send();
    for (let attempt = 0; attempt < 20 && now() < deadline; attempt++) {
      await wait(900);
      await focus(tv);
      const state = await playback(tv),
        matches = expected.title ? matchesVideo(state.title, expected) : hasTitle(state);
      const screen =
        (state.playback === 'playing' && matches) || (attempt % 4 !== 0 && remotePlaying(tv))
          ? null
          : await inspect(tv);
      if (inspectPicker(screen)) {
        if (resumed)
          throw Error(
            'YouTube returned to its profile picker again. Playback was stopped; select the configured profile with the remote before retrying.',
          );
        await profiles.ensure(tv, readScreen, screen);
        await ready(tv);
        resumed++;
        emit(
          tv,
          'profile_handoff',
          'A delayed saved-profile picker was resolved; resuming this same requested video once.',
        );
        await send();
        attempt = -1;
        continue;
      }
      stable = !isHome(screen) && state.playback === 'playing' && matches ? stable + 1 : 0;
      if (stable >= 2 && now() - sentAt >= 8000) {
        emit(
          tv,
          'playback_settled',
          'Requested playback remained active beyond the startup handoff window.',
        );
        return {
          message: 'YouTube video requested',
          expectedVideo: {
            id,
            ...(expected.id === id ? { title: expected.title, channel: expected.channel } : {}),
          },
          profileRecovered: resumed === 1,
          startupSettled: true,
        };
      }
    }
    emit(
      tv,
      'playback_unverified',
      'YouTube did not keep the requested playback active during the startup check.',
    );
    return {
      message:
        'Video requested; YouTube playback did not settle. Check for a loading or profile screen.',
      expectedVideo: {
        id,
        ...(expected.id === id ? { title: expected.title, channel: expected.channel } : {}),
      },
      startupSettled: false,
    };
  }
  return { prepare, play, ready };
}
module.exports = { createYouTubeSession };
