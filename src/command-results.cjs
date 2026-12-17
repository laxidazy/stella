const { foreground, mediaStatus } = require('./live-status.cjs');
const { readVolume } = require('./volume.cjs');
const RETRYABLE = new Set([
  'home',
  'play',
  'pause',
  'powerOn',
  'powerDown',
  'youtube',
  'reconnect',
  'video',
  'volumeSet',
  'inputSet',
  'appOpen',
]);
function recoveryFor(error, action) {
  const message = String(error?.message || error || 'The action could not finish.');
  let kind = 'retry',
    help = 'Check the TV screen, then retry the action.';
  if (error?.name === 'AbortError') {
    kind = 'canceled';
    help = 'The action was stopped. A command already sent may still finish.';
  } else if (error?.code === 'TV_SCREEN_CAPTURE_FAILED') {
    kind = 'screen';
    help =
      'Wait for YouTube to finish loading, then retry. A fresh screen is required before selecting a profile or video.';
  } else if (error?.code === 'XBOX_ASSISTANT_CONTROL_DISABLED') {
    kind = 'xbox-config';
    help =
      'On the Xbox, open Settings > Devices & connections > Digital assistants and enable digital assistants. Remote Play and Sleep are separate settings.';
  } else if (
    error?.code === 'XBOX_WAKE_UNAVAILABLE' ||
    error?.code === 'ErrorCallingWNS' ||
    /ErrorCallingWNS|Xbox wake did not/i.test(message)
  ) {
    kind = 'xbox-wake';
    help =
      'Turn the Xbox on once with its controller or console power button, then retry. Check Xbox Sleep mode and Remote features if it recurs. Microsoft account sign-in and TV reconnection are separate from wake delivery.';
  } else if (/unauthoriz|authenticat|authorize this computer/i.test(message)) {
    kind = 'authorize';
    help = 'Accept this computer in the TV’s ADB debugging prompt, then reconnect.';
  } else if (/^XBOX_TITLE_/.test(error?.code || '')) {
    kind = 'xbox-title';
    help =
      'Choose one of the matching installed Xbox titles or refresh the Xbox library. No game was launched.';
  } else if (
    /unreachable|offline|not found|disconnected|connection|ECONN|timed? ?out|timeout/i.test(message)
  ) {
    kind = 'connection';
    help =
      'Check that the TV is awake and connected to Wi-Fi, then reconnect. A request already sent will not be replayed automatically.';
  } else if (
    error?.code === 'YOUTUBE_SIGN_IN_REQUIRED' ||
    /YouTube requires sign-in/i.test(message)
  ) {
    kind = 'youtube-signin';
    help =
      'Complete YouTube sign-in on the TV with its remote, then ask again. Saved account data was not changed.';
  } else if (/profile/i.test(message)) {
    kind = 'profile';
    help = 'Select the configured profile in YouTube, then try again.';
  } else if (/installed app|launchable|find an installed|more than one app/i.test(message)) {
    kind = 'app';
    help = 'Refresh Apps & aliases for this TV and check the app name.';
  } else if (/verify|unexpected|menu|foreground|Quality|recommendation/i.test(message)) {
    kind = 'screen';
    help =
      'Check the current TV screen. Close any dialog or wait for loading or an ad to finish, then retry.';
  }
  return {
    kind,
    help,
    canReconnect: ['connection', 'authorize'].includes(kind),
    canRetry:
      RETRYABLE.has(action) &&
      !['canceled', 'authorize', 'app', 'youtube-signin', 'xbox-title'].includes(kind),
  };
}
const videoTitle = (s) =>
  String(s || '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
function matchesVideo(observed, expected) {
  const actual = videoTitle(observed),
    wanted = videoTitle(expected?.title);
  if (!actual || !wanted) return false;
  if (expected.partialTitle)
    return (
      wanted.length >= 15 &&
      wanted.split(' ').length >= 3 &&
      (actual === wanted || actual.startsWith(wanted + ' '))
    );
  const full = videoTitle(expected.title + (expected.channel ? ', ' + expected.channel : ''));
  return (
    actual === full || (!expected.channel && (actual === wanted || actual.startsWith(wanted + ' ')))
  );
}
function music(text) {
  return /- STREAM_MUSIC:\s*([\s\S]*?)(?=\n\s*- STREAM_|$)/.exec(text)?.[1] || '';
}
function muted(text) {
  const value = /\bMuted:\s*(true|false)/.exec(music(text));
  return value ? value[1] === 'true' : null;
}
function createCommandResults({ run, tvs, wait = (ms) => new Promise((r) => setTimeout(r, ms)) }) {
  const read = (tv, service) => run(['-s', tvs[tv], 'shell', 'dumpsys', service]);
  async function before(tv, action) {
    if (!['volumeUp', 'volumeDown', 'mute'].includes(action)) return null;
    try {
      const text = await read(tv, 'audio');
      return { volume: readVolume(text), muted: muted(text) };
    } catch (e) {
      if (['AbortError', 'TimeoutError'].includes(e.name)) throw e;
      return null;
    }
  }
  async function verify(tv, action, detail = {}, previous) {
    detail = detail && typeof detail === 'object' ? detail : {};
    const result = (confirmation, message, extra = {}) => ({
      ...detail,
      confirmation,
      message,
      ...extra,
    });
    if (action === 'xboxPowerOn' && detail.ready === false)
      return result('unverified', detail.message);
    if (action === 'youtube' && detail.foregroundOnly) return result('unverified', detail.message);
    if (action === 'youtubeSearch')
      return result(
        detail.searchVerified === true ? 'confirmed' : 'unverified',
        detail.message || 'YouTube search sent; its screen has not been confirmed.',
        detail.searchVerified === true
          ? {}
          : {
              recovery: {
                kind: 'unverified',
                help: 'Check the TV search screen. No video was selected and the search was not repeated.',
                canCheck: false,
                canRetry: false,
              },
            },
      );
    if (
      [
        'volumeSet',
        'volumeAdjust',
        'inputSet',
        'appOpen',
        'qualityMax',
        'reconnect',
        'savedSave',
        'sleepSet',
        'sleepCancel',
        'adPause',
        'adResume',
        'adEnable',
        'adDisable',
        'xboxPowerOn',
      ].includes(action)
    )
      return result('confirmed', detail.message || 'Setting confirmed.');
    if (['mirrorStart', 'mirrorStop'].includes(action)) return result('requested', detail.message);
    if (action.startsWith('xbox'))
      return result('requested', detail.message || 'Xbox request accepted.');
    if (['up', 'down', 'left', 'right', 'select', 'back'].includes(action))
      return result('requested', 'Remote button sent.');
    const videoAction = ['video', 'savedRandom', 'recommendedPlay'].includes(action);
    if (videoAction && !detail.expectedVideo?.title)
      return result(
        'requested',
        detail.message || 'Video requested; its playback identity is unavailable.',
      );
    try {
      for (let attempt = 0; attempt < (videoAction ? 4 : 3); attempt++) {
        if (attempt) await wait(350);
        if (videoAction) {
          if (foreground(await read(tv, 'window')) !== 'com.amazon.firetv.youtube') continue;
          const state = mediaStatus(await read(tv, 'media_session'), 'com.amazon.firetv.youtube');
          if (state.playback === 'playing' && matchesVideo(state.title, detail.expectedVideo))
            return result('confirmed', 'Playing ' + detail.expectedVideo.title + '.');
        } else if (['powerOn', 'powerDown'].includes(action)) {
          const power = await read(tv, 'power'),
            on = /mWakefulness=Awake/.test(power),
            off = /mWakefulness=Asleep|mWakefulness=Dozing/.test(power);
          if ((action === 'powerOn' && on) || (action === 'powerDown' && off))
            return result('confirmed', action === 'powerOn' ? 'TV is awake.' : 'TV is in standby.');
        } else if (action === 'home') {
          if (
            /mCurrentFocus[^\n]*com\.amazon\.(?:firelauncher|tv\.launcher)\//.test(
              await read(tv, 'window'),
            )
          )
            return result('confirmed', 'Fire TV Home is open.');
        } else if (action === 'youtube') {
          if (foreground(await read(tv, 'window')) === 'com.amazon.firetv.youtube')
            return result('confirmed', detail.message || 'YouTube is open.');
        } else if (['play', 'pause'].includes(action)) {
          const pkg = foreground(await read(tv, 'window'));
          if (!pkg) break;
          const state = mediaStatus(await read(tv, 'media_session'), pkg);
          if (state.playback === (action === 'play' ? 'playing' : 'paused'))
            return result(
              'confirmed',
              action === 'play' ? 'Playback resumed.' : 'Playback paused.',
            );
        } else if (['volumeUp', 'volumeDown', 'mute'].includes(action)) {
          const text = await read(tv, 'audio');
          if (action === 'mute') {
            const value = muted(text);
            if (
              previous?.muted !== null &&
              previous?.muted !== undefined &&
              value !== null &&
              value !== previous.muted
            )
              return result('confirmed', value ? 'TV is muted.' : 'TV is unmuted.');
          } else {
            const state = readVolume(text),
              old = previous?.volume?.value;
            if (
              Number.isInteger(old) &&
              (action === 'volumeUp'
                ? state.value > old || (old === state.max && state.value === old)
                : state.value < old || (old === state.min && state.value === old))
            )
              return result('confirmed', 'Volume is ' + state.value + '.', { volume: state.value });
          }
        } else return result('requested', detail.message || 'Request sent.');
      }
    } catch (e) {
      if (['AbortError', 'TimeoutError'].includes(e.name)) throw e;
    }
    return result(
      'unverified',
      'Request sent; the TV has not confirmed ' +
        ({
          play: 'resumed playback',
          pause: 'paused playback',
          home: 'Home',
          powerOn: 'wake',
          powerDown: 'standby',
          youtube: 'YouTube',
          mute: 'the mute change',
          volumeUp: 'the volume change',
          volumeDown: 'the volume change',
        }[action] || (videoAction ? 'the selected video playback' : 'the result')) +
        '.',
      {
        recovery: {
          kind: 'unverified',
          help: videoAction
            ? 'The selected video has not been confirmed yet. Wait for loading or an ad to finish; no playback request was repeated.'
            : 'Use Check result to read the TV again. This does not repeat the action.',
          canCheck: !videoAction,
          canRetry: false,
        },
      },
    );
  }
  return { before, verify };
}
module.exports = { createCommandResults, recoveryFor, muted, matchesVideo };
