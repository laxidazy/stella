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
  async function ready(tv) {
    const deadline = now() + 40000;
    let stable = 0,
      lastKind = '',
      selected = false;
    for (let attempt = 0; attempt < 8 && now() < deadline; attempt++) {
      await focus(tv);
      const screen = await readScreen(tv);
      requireSession(screen);
      if (inspectPicker(screen)) {
        await profiles.ensure(tv, readScreen, screen);
        selected = true;
        stable = 0;
        lastKind = '';
        emit(tv, 'profile_selected', 'Selected the configured profile.');
        continue;
      }
      let kind = isHome(screen)
        ? 'home'
        : isSearchEditor(screen) || isSearchResults(screen)
          ? 'search'
          : '';
      if (!kind) {
        const state = await playback(tv);
        if (['playing', 'paused'].includes(state.playback) && hasTitle(state))
          kind = 'player:' + state.title;
      }
      stable = kind && kind === lastKind ? stable + 1 : kind ? 1 : 0;
      lastKind = kind;
      if (stable >= 2) {
        emit(tv, 'session_ready', 'YouTube profile/startup settled before playback.');
        return { selectedProfile: selected };
      }
      await wait(700);
    }
    throw Error(
      'YouTube is still restoring its profile or loading. No video link was sent. Wait for YouTube Home, then ask again.',
    );
  }
  async function prepare(tv) {
    await launcher.open(tv);
    return ready(tv);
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
    for (let attempt = 0; attempt < 8 && now() < deadline; attempt++) {
      await wait(700);
      await focus(tv);
      const screen = await readScreen(tv);
      requireSession(screen);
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
      const state = await playback(tv),
        matches = expected.title ? matchesVideo(state.title, expected) : hasTitle(state);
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
