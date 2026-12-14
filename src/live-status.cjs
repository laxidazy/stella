function foreground(dump) {
  return (
    /mCurrentFocus[^\n]*?\s([A-Za-z0-9_.]+)\//.exec(dump)?.[1] ||
    /mFocusedApp[^\n]*?\s([A-Za-z0-9_.]+)\//.exec(dump)?.[1] ||
    null
  );
}
function mediaStatus(dump, pkg) {
  const blocks = dump
    .split(/(?=\bpackage=)/)
    .filter((b) => b.startsWith('package=' + pkg + '\n') || b.startsWith('package=' + pkg + '\r'));
  const block = blocks.find((b) => /active=true/.test(b));
  if (!block) return { playback: 'unknown', title: null };
  const state = Number(/PlaybackState\s*\{state=(\d+)/.exec(block)?.[1]);
  return {
    playback:
      { 0: 'stopped', 1: 'stopped', 2: 'paused', 3: 'playing', 6: 'buffering' }[state] || 'unknown',
    title:
      /metadata:\s*size=\d+, description=(.+), null\s*$/m.exec(block)?.[1]?.slice(0, 300) || null,
  };
}
function createLiveStatus({
  run,
  tvs,
  queue,
  catalog,
  adSkipper,
  activity,
  connections,
  now = Date.now,
}) {
  let cache = {},
    checked = 0,
    pending;
  async function refresh() {
    if (pending) return pending;
    if (now() - checked < 12000 && checked) return cache;
    pending = (async () => {
      const devices = await run(['devices']);
      await Promise.all(
        Object.entries(tvs).map(async ([tv, serial]) => {
          let connection =
            devices
              .split(/\r?\n/)
              .find((s) => s.startsWith(serial + '\t'))
              ?.split(/\s+/)[1] || 'disconnected';
          if (connection !== 'device' && !connections) {
            cache[tv] = { connection, checkedAt: now(), playback: 'unknown' };
            return;
          }
          await queue.run(
            tv,
            async () => {
              if (connections)
                try {
                  await connections.ensure(tv, {
                    background: true,
                    force: connection === 'device',
                  });
                  connection = 'device';
                } catch (e) {
                  cache[tv] = {
                    connection: e.connectionState || 'offline',
                    checkedAt: now(),
                    playback: 'unknown',
                    connectionInfo: connections.status(tv),
                  };
                  return;
                }
              const result = {
                connection,
                checkedAt: now(),
                playback: 'unknown',
                volume: null,
                input: null,
                app: null,
              };
              try {
                const window = await run(['-s', serial, 'shell', 'dumpsys', 'window']);
                const pkg = foreground(window);
                result.package = pkg;
                result.app = catalog.label(tv, pkg);
                const power = await run(['-s', serial, 'shell', 'dumpsys', 'power']);
                result.power = /mWakefulness=Awake/.test(power)
                  ? 'awake'
                  : /mWakefulness=Asleep|mWakefulness=Dozing/.test(power)
                    ? 'asleep'
                    : 'unknown';
                try {
                  result.volume = require('./volume.cjs').readVolume(
                    await run(['-s', serial, 'shell', 'dumpsys', 'audio']),
                  ).value;
                } catch {}
                if (pkg === 'com.amazon.tv.inputpreference.service') {
                  result.app = 'External input';
                  const dump = await run(['-s', serial, 'shell', 'dumpsys', 'tv_input']);
                  const { discover, activeIds } = require('./inputs.cjs');
                  const map = discover(dump),
                    active = activeIds(dump);
                  const key = Object.keys(map).find((k) => active.includes(map[k]));
                  result.input = key
                    ? key.toUpperCase().replace('HDMI', 'HDMI ')
                    : 'External input';
                } else {
                  result.input = 'Fire TV';
                  if (pkg)
                    Object.assign(
                      result,
                      mediaStatus(
                        await run(['-s', serial, 'shell', 'dumpsys', 'media_session']),
                        pkg,
                      ),
                    );
                }
              } catch (e) {
                result.error = e.message;
              }
              if (
                activity &&
                result.playback !== 'unknown' &&
                cache[tv]?.playback &&
                result.playback !== cache[tv].playback
              )
                activity.add({
                  tv,
                  action: 'playback',
                  source: 'observation',
                  outcome: 'observed',
                  message:
                    'Observed playback: ' +
                    result.playback +
                    '. This does not identify what caused the change.',
                });
              cache[tv] = result;
            },
            { kind: 'status', cancelable: false, label: 'Read live status' },
          );
          if (!cache[tv]) cache[tv] = { connection, playback: 'unknown', checkedAt: null };
        }),
      );
      checked = now();
      return cache;
    })().finally(() => (pending = null));
    return pending;
  }
  return {
    async get() {
      await refresh();
      return Object.fromEntries(
        Object.keys(tvs).map((tv) => [
          tv,
          {
            ...cache[tv],
            connectionInfo: connections?.status(tv) || cache[tv]?.connectionInfo,
            queued: queue.list
              ? queue.list().filter((j) => j.targets.includes(tv)).length
              : queue.pending(tv),
            adMonitor: adSkipper.status().tvs[tv],
          },
        ]),
      );
    },
    invalidate() {
      checked = 0;
    },
  };
}
module.exports = { createLiveStatus, foreground, mediaStatus };
