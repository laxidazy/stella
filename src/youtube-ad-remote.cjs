const fs = require('node:fs'),
  path = require('node:path'),
  { spawn } = require('node:child_process');
const { STATE } = require('./storage.cjs'),
  { protect } = require('./xbox-auth.cjs');
function createYouTubeAdRemote({
  tvs,
  stateDir = STATE,
  start = spawn,
  crypt = protect,
  now = Date.now,
  platform = process.platform,
} = {}) {
  const clients = new Map(),
    states = Object.fromEntries(
      Object.keys(tvs).map((tv) => [
        tv,
        { connected: false, skipEnabled: false, adState: 'unknown', revision: 0, events: 0 },
      ]),
    );
  let handler = () => {},
    closed = false,
    sequence = 0;
  const file = (tv) => path.join(stateDir, `youtube-${tv}.dpapi`);
  const paired = (tv) => !!states[tv] && fs.existsSync(file(tv));
  function status(tv) {
    const client = clients.get(tv);
    return {
      ...states[tv],
      connected: !!(states[tv]?.connected && client && now() - client.lastMessageAt < 15000),
      lastMessageAt: client?.lastMessageAt || 0,
      paired: paired(tv),
    };
  }
  function stop(tv, error, retryMs) {
    const client = clients.get(tv);
    if (!client) return;
    clients.delete(tv);
    const state = states[tv];
    state.failures = retryMs === 0 ? 0 : (state.failures || 0) + 1;
    const delay = retryMs ?? Math.min(15000, 1000 * 2 ** Math.min(state.failures - 1, 4));
    Object.assign(state, {
      connected: false,
      skipEnabled: false,
      adState: 'unknown',
      retryAt: now() + delay,
    });
    for (const request of client.pending.values()) {
      clearTimeout(request.timer);
      request.reject(error);
    }
    client.pending.clear();
    client.process?.stdin?.end();
    client.process?.kill();
  }
  function suspend(tv) {
    stop(tv, Error('YouTube playback is inactive.'), 0);
  }
  async function ensure(tv) {
    if (closed || !paired(tv)) return;
    const existing = clients.get(tv);
    if (existing) {
      if (now() - existing.lastMessageAt < (existing.everConnected ? 15000 : 65000)) return;
      states[tv].diagnostic = 'YouTube event stream stalled; reconnecting.';
      stop(tv, Error('YouTube event stream stalled.'), 1000);
      return;
    }
    if (now() < (states[tv].retryAt || 0)) return;
    // Reserve before decryption to prevent overlapping launches.
    const client = {
      process: null,
      pending: new Map(),
      save: Promise.resolve(),
      lastMessageAt: now(),
      everConnected: false,
    };
    clients.set(tv, client);
    states[tv].connectionAttempts = (states[tv].connectionAttempts || 0) + 1;
    Object.assign(states[tv], {
      connected: false,
      skipEnabled: false,
      adState: 'unknown',
      lastEvent: 0,
      playbackAt: 0,
      heartbeatAt: 0,
      revision: 0,
    });
    let stage = 'pairing';
    try {
      const auth = JSON.parse(await crypt(fs.readFileSync(file(tv), 'utf8'), true));
      if (closed || clients.get(tv) !== client) return;
      stage = 'worker';
      const worker = start(
        path.join(
          __dirname,
          'youtube-lounge-runtime',
          platform === 'win32' ? 'Scripts' : 'bin',
          platform === 'win32' ? 'python.exe' : 'python',
        ),
        [path.join(__dirname, 'youtube-ad-worker.py')],
        { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] },
      );
      client.process = worker;
      let buffer = '';
      worker.stdout.setEncoding('utf8');
      worker.stderr.setEncoding('utf8');
      worker.stderr.on('data', () => {});
      worker.stdout.on('data', (chunk) => {
        buffer += chunk;
        if (buffer.length > 1000000) {
          stop(tv, Error('YouTube remote response was too large.'));
          return;
        }
        let end;
        while ((end = buffer.indexOf('\n')) !== -1) {
          const line = buffer.slice(0, end);
          buffer = buffer.slice(end + 1);
          if (!line.trim()) continue;
          try {
            const event = JSON.parse(line);
            if (clients.get(tv) !== client) continue;
            client.lastMessageAt = now();
            if (event.kind === 'auth')
              client.save = client.save
                .then(async () => {
                  const encrypted = await crypt(JSON.stringify(event.state));
                  if (clients.get(tv) === client) {
                    require('./storage.cjs').writePrivate(file(tv), encrypted);
                  }
                })
                .catch(() => {
                  if (clients.get(tv) === client)
                    states[tv].diagnostic = 'Could not save the refreshed YouTube pairing.';
                });
            else if (event.kind === 'connected') {
              client.everConnected = true;
              client.connectedAt = now();
              Object.assign(states[tv], { connected: true, diagnostic: null, retryAt: 0 });
              handler(tv, event);
            } else if (event.kind === 'health') {
              states[tv].heartbeatAt = now();
              states[tv].lastSignalAgeMs = Number.isFinite(event.lastSignalAgeMs)
                ? event.lastSignalAgeMs
                : null;
              for (const key of ['adEvents', 'playbackEvents', 'lastAdSignalAgeMs'])
                if (event[key] === null || Number.isFinite(event[key]))
                  states[tv][key] = event[key];
              for (const key of ['eventStreamHealthy', 'adProbeTransportHealthy'])
                if (typeof event[key] === 'boolean') states[tv][key] = event[key];
              if (event.eventStreamHealthy === false && event.adProbeTransportHealthy === true) {
                states[tv].diagnostic =
                  'YouTube events are silent; ad-specific Skip checks remain active.';
                states[tv].diagnosticStage = 'event_stream_silent';
              } else if (event.eventStreamHealthy === true) {
                states[tv].diagnostic = null;
                states[tv].diagnosticStage = null;
              }
              if (now() - client.connectedAt >= 30000 && event.eventStreamHealthy !== false)
                states[tv].failures = 0;
            } else if (event.kind === 'stream')
              states[tv].streamResubscriptions = (states[tv].streamResubscriptions || 0) + 1;
            else if (event.kind === 'ad') {
              Object.assign(states[tv], {
                adState: event.state,
                skipEnabled: event.skipEnabled === true,
                revision: event.revision,
                adSequence: event.adSequence || 0,
                lastEvent: now(),
                events: states[tv].events + 1,
              });
              handler(tv, event);
            } else if (event.kind === 'playback') {
              states[tv].playback = event.state;
              states[tv].playbackAt = now();
              handler(tv, event);
            } else if (event.kind === 'reply') {
              const request = client.pending.get(event.id);
              if (request) {
                client.pending.delete(event.id);
                clearTimeout(request.timer);
                request.resolve({ accepted: event.accepted === true, reason: event.reason });
              }
            } else if (event.kind === 'failed' || event.kind === 'disconnected') {
              states[tv].diagnostic =
                'YouTube remote disconnected; reconnecting when playback is active.';
              states[tv].diagnosticStage = /^[a-z_]{1,40}$/.test(event.stage || '')
                ? event.stage
                : event.kind;
              stop(tv, Error('YouTube remote disconnected.'));
            }
          } catch {
            stop(tv, Error('Could not read a YouTube remote event.'));
          }
        }
      });
      worker.stdin.on('error', () => {
        if (clients.get(tv) === client) stop(tv, Error('YouTube remote input closed.'));
      });
      worker.on('error', () => {
        if (clients.get(tv) === client) stop(tv, Error('Could not start the YouTube remote.'));
      });
      worker.on('exit', () => {
        if (clients.get(tv) === client) stop(tv, Error('YouTube remote stopped.'));
      });
      worker.stdin.write(
        JSON.stringify({ name: `Command Center - ${tv === 'top' ? 'Top' : 'Bottom'} TV`, auth }) +
          '\n',
      );
    } catch {
      if (clients.get(tv) === client) {
        clients.delete(tv);
        states[tv].connected = false;
        states[tv].retryAt = now() + 15000;
        states[tv].diagnostic =
          stage === 'pairing'
            ? 'Could not open the saved YouTube pairing.'
            : 'Could not start the YouTube remote worker.';
      }
    }
  }
  function skip(tv, revision) {
    const client = clients.get(tv),
      state = states[tv];
    if (
      !client?.process ||
      !status(tv).connected ||
      !state.skipEnabled ||
      state.revision !== revision ||
      now() - state.lastEvent >= 10000
    )
      return Promise.resolve({ accepted: false, reason: 'ad_changed' });
    return new Promise((resolve, reject) => {
      const id = ++sequence,
        timer = setTimeout(() => {
          client.pending.delete(id);
          reject(Error('YouTube skip command timed out.'));
        }, 12000);
      timer.unref();
      client.pending.set(id, { resolve, reject, timer });
      client.process.stdin.write(JSON.stringify({ id, action: 'skipAd', revision }) + '\n');
    });
  }
  return {
    paired,
    status,
    ensure,
    skip,
    suspend,
    onChange(fn) {
      handler = fn;
    },
    close() {
      closed = true;
      for (const tv of [...clients.keys()]) stop(tv, Error('YouTube remote closed.'));
    },
  };
}
module.exports = { createYouTubeAdRemote };
