const { mediaStatus } = require('./live-status.cjs');
const YOUTUBE = 'com.amazon.firetv.youtube';
function parsePlayback(dump) {
  const focus = /mCurrentFocus=([^\r\n]*)/.exec(dump)?.[1] || '';
  const youtube = focus.includes(YOUTUBE + '/');
  const awake = /mWakefulness=Awake/.test(dump);
  return {
    youtube,
    awake,
    playback: youtube && awake ? mediaStatus(dump, YOUTUBE).playback : 'inactive',
  };
}
function createAdPlaybackReader(run) {
  return async (serial) =>
    parsePlayback(
      await run([
        '-s',
        serial,
        'shell',
        'dumpsys window | grep -m 1 mCurrentFocus; dumpsys power | grep -m 1 mWakefulness; dumpsys media_session',
      ]),
    );
}
module.exports = { parsePlayback, createAdPlaybackReader };
