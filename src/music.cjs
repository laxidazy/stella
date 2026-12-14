const path = require('node:path'),
  { randomUUID } = require('node:crypto');
const { STATE, load, write } = require('./storage.cjs');
const { createMusicAssistant, localUrl } = require('./music-assistant.cjs');
const {
  parseMusicRequest,
  isMusicControlRequest,
  isDeferredMusicRequest,
  normalize,
} = require('./music-commands.js');
const DEFAULTS = {
  enabled: false,
  url: '',
  playerId: '',
  provider: 'apple_music',
  ducking: false,
  duckVolume: 15,
};
const text = (v, max = 180) => (typeof v === 'string' ? v.slice(0, max) : '');
const playlistTitle = (s) =>
  normalize(String(s).replace(/['’]/g, '')).replace(/\bright now\b/g, 'rn');
function matches(choices, query, type) {
  const key = type === 'playlist' ? playlistTitle(query) : normalize(query);
  let found = choices.filter(
    (c) =>
      (!['playlist', 'artist'].includes(type) || c.mediaType === type) &&
      ((type === 'playlist' ? playlistTitle(c.name) : normalize(c.name)) === key ||
        normalize(c.name + ' by ' + c.artist) === normalize(query)),
  );
  if (!found.length && type === 'playlist' && key.split(' ').length >= 2)
    found = choices.filter(
      (c) => c.mediaType === 'playlist' && playlistTitle(c.name).startsWith(key + ' '),
    );
  if (['playlist', 'artist'].includes(type) && found.length > 1) {
    const saved = found.filter((c) => c.uri.startsWith('library://')),
      title = type === 'playlist' ? playlistTitle : normalize;
    if (saved.length === 1 && found.every((c) => title(c.name) === title(saved[0].name)))
      return saved;
  }
  return found;
}
function media(item) {
  const m = item?.media_item || item || {};
  return {
    name: text(m.name || item?.name),
    uri: text(m.uri, 600),
    mediaType: text(m.media_type, 30),
    artist: (m.artists || [])
      .slice(0, 6)
      .map((a) => text(a.name, 100))
      .join(', '),
    album: text(m.album?.name),
    duration: Number.isFinite(item?.duration)
      ? item.duration
      : Number.isFinite(m.duration)
        ? m.duration
        : null,
    queueItemId: text(item?.queue_item_id),
  };
}
function createMusic({
  stateDir = STATE,
  fetcher = fetch,
  adapterFactory = createMusicAssistant,
  credentialStore = null,
  env = process.env,
  now = Date.now,
  onEvent = () => {},
  pollMs = 1500,
} = {}) {
  const file = path.join(stateDir, 'music.json');
  let config = { ...DEFAULTS, ...load(file, {}) },
    token = env.STELLA_MUSIC_ASSISTANT_TOKEN || '',
    tail = Promise.resolve(),
    busy = 0,
    cache = null,
    revision = 0,
    last = null,
    duck = null,
    closed = false;
  const selections = new Map(),
    pending = new Map(),
    leases = new Map();
  let initialized = !credentialStore,
    configuring = false;
  const trackStop = require('./music-track-stop.cjs').createTrackStop({
    file: path.join(stateDir, 'music-stop-after.json'),
    load,
    write,
    now,
    adapter,
    snapshot,
    playerId: () => config.playerId,
    onEvent,
  });
  const initialization = credentialStore
    ? credentialStore
        .load(config.url)
        .then((saved) => {
          if (!token) token = saved;
        })
        .catch(() => {
          last = {
            at: now(),
            code: 'auth_required',
            error: 'The saved music credential could not be restored. Enter a new access token.',
          };
        })
        .finally(() => {
          initialized = true;
        })
    : Promise.resolve();
  function ready() {
    return (
      initialized && !configuring && config.enabled && !!config.url && !!config.playerId && !!token
    );
  }
  function configured() {
    return !!config.url && !!config.playerId;
  }
  function status() {
    return {
      config: { ...config },
      tokenConfigured: !!token,
      credentialStorage: credentialStore
        ? 'Encrypted on this host'
        : 'Host environment or host memory for this server run only',
      ready: !!(ready() && cache),
      connection: !configured()
        ? 'not_configured'
        : !config.enabled
          ? 'disabled'
          : !token
            ? 'auth_required'
            : cache
              ? 'connected'
              : last?.code || 'not_checked',
      message: !configured()
        ? 'Ready for setup when your Pi arrives. Connect Music Assistant and Apple Music there, then select its player here.'
        : !config.enabled
          ? 'Music playback is disabled.'
          : !token
            ? 'Add a Music Assistant access token on the host.'
            : last?.error ||
              (!cache ? 'Check the connection before playback.' : 'Connected to Music Assistant.'),
      snapshot: cache ? structuredClone(cache) : null,
      last: structuredClone(last),
      ducked: !!duck,
      stopAfterCurrent: trackStop.status(),
    };
  }
  function adapter() {
    return adapterFactory({ ...config, token, fetcher });
  }
  function unavailable() {
    return !configured()
      ? 'Apple Music playback is not connected yet. Set up Music Assistant on the Pi and connect its player in Music settings.'
      : !config.enabled
        ? 'Music playback is disabled in Music settings.'
        : !token
          ? 'Music Assistant needs an access token on the host.'
          : 'Music Assistant is unavailable.';
  }
  function serial(task) {
    busy++;
    const run = tail.then(task);
    tail = run.catch(() => {});
    return run.finally(() => busy--);
  }
  function assertReady() {
    if (!ready()) throw Error(unavailable());
  }
  function cleanSnapshot(raw) {
    const p = raw.player,
      q = raw.queue,
      state = text(q?.state || p.playback_state || 'unknown', 30),
      delta =
        state === 'playing' && Number.isFinite(q?.elapsed_time_last_updated)
          ? Math.max(0, now() / 1000 - q.elapsed_time_last_updated)
          : 0;
    return {
      player: {
        id: text(p.player_id),
        name: text(p.name),
        available: p.available !== false,
        volume: Number.isInteger(p.volume_level) ? p.volume_level : null,
        muted: p.volume_muted === true,
      },
      queueId: text(raw.queueId),
      state,
      shuffle: q?.shuffle_enabled === true,
      current: media(q?.current_item),
      sources: (q?.sources || []).slice(0, 30).map(media),
      elapsed: Number.isFinite(q?.elapsed_time) ? q.elapsed_time + delta : null,
      items: (raw.items || [])
        .slice(0, 30)
        .map((i) => ({ ...media(i), queueItemId: text(i.queue_item_id) })),
      checkedAt: now(),
    };
  }
  async function snapshot(signal) {
    await initialization;
    assertReady();
    const r = revision;
    try {
      const out = cleanSnapshot(await adapter().snapshot(signal));
      signal?.throwIfAborted();
      if (r !== revision) throw Error('Music settings changed. Try again.');
      cache = out;
      last = null;
      return out;
    } catch (e) {
      if (r === revision) {
        cache = null;
        last = {
          at: now(),
          code: /access expired|permission|token/i.test(e.message)
            ? 'auth_required'
            : 'unreachable',
          error: e.message,
        };
      }
      throw e;
    }
  }
  async function refresh(signal) {
    await initialization;
    if (!ready()) return status();
    try {
      await snapshot(signal);
    } catch {}
    return status();
  }
  async function players(signal) {
    await initialization;
    if (configuring) throw Error('Music settings are being saved.');
    if (!config.url || !token)
      throw Error('Enter a Music Assistant address and access token first.');
    const list = await adapter().players(signal);
    return (Array.isArray(list) ? list : []).slice(0, 100).map((p) => ({
      id: text(p.player_id),
      name: text(p.name),
      available: p.available !== false,
    }));
  }
  function configure(input) {
    if (!initialized) return initialization.then(() => configure(input));
    if (configuring) throw Error('Music settings are being saved.');
    if (busy) throw Error('Wait for the music request to finish before changing settings.');
    if (trackStop.active())
      throw Error('Cancel stop after this song before changing the music connection.');
    if (
      !input ||
      Object.keys(input).some(
        (k) =>
          ![
            'enabled',
            'url',
            'playerId',
            'provider',
            'ducking',
            'duckVolume',
            'token',
            'clearToken',
          ].includes(k),
      )
    )
      throw Error('Unsupported music settings.');
    const next = { ...config };
    for (const k of ['enabled', 'ducking'])
      if (input[k] !== undefined) {
        if (typeof input[k] !== 'boolean') throw Error('Use a checkbox for ' + k + '.');
        next[k] = input[k];
      }
    for (const [k, max] of [
      ['playerId', 180],
      ['provider', 100],
    ])
      if (input[k] !== undefined) {
        if (typeof input[k] !== 'string' || input[k].length > max || /[\x00-\x1f]/.test(input[k]))
          throw Error('Invalid ' + k + '.');
        next[k] = input[k].trim();
      }
    if (input.url !== undefined) next.url = input.url === '' ? '' : localUrl(input.url);
    if (!/^[a-zA-Z0-9_-]{1,100}$/.test(next.provider))
      throw Error('Use the Apple Music provider ID from Music Assistant.');
    if (input.duckVolume !== undefined) {
      if (!Number.isInteger(input.duckVolume) || input.duckVolume < 0 || input.duckVolume > 30)
        throw Error('Set listening volume between 0 and 30.');
      next.duckVolume = input.duckVolume;
    }
    if (
      input.token !== undefined &&
      (typeof input.token !== 'string' ||
        input.token.length > 12000 ||
        /[\x00-\x20]/.test(input.token))
    )
      throw Error('Invalid Music Assistant token.');
    if (input.clearToken !== undefined && typeof input.clearToken !== 'boolean')
      throw Error('Invalid token setting.');
    // Do not send an old server's credentials to a newly entered endpoint.
    const changed = next.url !== config.url;
    let nextToken = changed ? '' : token;
    if (input.clearToken) nextToken = '';
    if (input.token) nextToken = input.token;
    if (duck)
      throw Error(
        'End voice listening first so its music volume can be restored before changing settings.',
      );
    const commit = () => {
      write(file, next);
      config = next;
      token = nextToken;
      revision++;
      cache = null;
      last = null;
      leases.clear();
      selections.clear();
      pending.clear();
      return status();
    };
    if (!credentialStore) return commit();
    configuring = true;
    return credentialStore
      .save(next.url, nextToken)
      .then(() => {
        configuring = false;
        return commit();
      })
      .finally(() => {
        configuring = false;
      });
  }
  function prune() {
    for (const [k, v] of selections) if (v.expiresAt < now()) selections.delete(k);
    for (const [k, v] of pending) if (v.expiresAt < now()) pending.delete(k);
    while (selections.size > 100) selections.delete(selections.keys().next().value);
    while (pending.size > 32) pending.delete(pending.keys().next().value);
  }
  async function search(input, signal) {
    await initialization;
    assertReady();
    if (
      typeof input.query !== 'string' ||
      !input.query.trim() ||
      input.query.length > 300 ||
      !['auto', 'track', 'album', 'artist', 'playlist'].includes(input.mediaType || 'auto')
    )
      throw Error('Search for a song, artist, album or playlist (up to 300 characters).');
    const version = revision,
      found = await adapter().search(input, signal);
    signal?.throwIfAborted();
    if (version !== revision) throw Error('Music settings changed. Search again.');
    prune();
    const choices = [];
    for (const group of ['tracks', 'artists', 'albums', 'playlists'])
      for (const item of found?.[group] || []) {
        const m = media(item);
        if (
          !m.name ||
          !m.uri ||
          !['track', 'artist', 'album', 'playlist'].includes(m.mediaType) ||
          !/^([a-zA-Z0-9_-]+):\/\/(track|artist|album|playlist)\//.test(m.uri) ||
          choices.some((x) => x.uri === m.uri)
        )
          continue;
        const id = randomUUID();
        const entry = { ...m, id, expiresAt: now() + 120000 };
        selections.set(id, entry);
        choices.push(entry);
        if (choices.length >= 20) break;
      }
    return choices.slice(0, 20).map(({ expiresAt, ...c }) => c);
  }
  function result(action, detail, { confirmed = false, ok = true, error, snapshot: state } = {}) {
    const row = {
      tv: 'music',
      action: 'music' + action[0].toUpperCase() + action.slice(1),
      ok,
      confirmation: confirmed ? 'confirmed' : ok ? 'requested' : 'unverified',
      ...(error ? { error } : { message: detail }),
    };
    return {
      kind: 'command',
      music: true,
      reply: detail,
      message: detail,
      results: [row],
      ...(state ? { musicStatus: state } : {}),
      ...(error ? { error } : {}),
    };
  }
  async function execute(input, { signal } = {}) {
    return serial(async () => {
      await initialization;
      signal?.throwIfAborted();
      const action = input?.action;
      if (
        ![
          'play',
          'enqueue',
          'resume',
          'pause',
          'stop',
          'next',
          'previous',
          'shuffle',
          'volume',
          'volumeAdjust',
          'stopAfterCurrent',
          'cancelStopAfterCurrent',
        ].includes(action)
      )
        throw Error('Unsupported music action.');
      assertReady();
      if (action === 'stopAfterCurrent') {
        const state = await trackStop.arm(signal);
        return {
          ...result(action, 'Music will stop after this song finishes.', {
            confirmed: true,
            snapshot: state,
          }),
          stopAfterCurrent: trackStop.status(),
        };
      }
      if (action === 'cancelStopAfterCurrent') {
        const canceled = await trackStop.cancel(signal);
        return result(
          action,
          canceled ? 'Canceled stopping after this song.' : 'No stop-after-song request is active.',
          { confirmed: true },
        );
      }
      let uri, selected;
      prune();
      if (['play', 'enqueue'].includes(action)) {
        selected = selections.get(input.selection);
        if (!selected) throw Error('That music choice expired. Search again before playing it.');
        uri = selected.uri;
      }
      if (action === 'shuffle' && typeof input.enabled !== 'boolean')
        throw Error('Choose shuffle on or off.');
      if (
        input.shuffle !== undefined &&
        (typeof input.shuffle !== 'boolean' || !['play', 'resume'].includes(action))
      )
        throw Error(
          'Shuffle playback applies to Play or Resume; use shuffle on/off to change only the setting.',
        );
      if (
        ['volume', 'volumeAdjust'].includes(action) &&
        (!Number.isInteger(input.value) ||
          (action === 'volume' && (input.value < 0 || input.value > 100)) ||
          (action === 'volumeAdjust' && (input.value === 0 || Math.abs(input.value) > 10)))
      )
        throw Error('Set music volume from 0 to 100, or adjust by 1–10.');
      const before = await snapshot(signal);
      let value = input.value;
      if (action === 'volumeAdjust') {
        if (before.player.volume === null)
          throw Error('The music player did not report its volume.');
        value = Math.max(0, Math.min(100, (duck?.baseline ?? before.player.volume) + value));
      }
      const applied =
        duck && ['volume', 'volumeAdjust'].includes(action)
          ? Math.min(value, config.duckVolume)
          : value;
      if (trackStop.active() && ['play', 'stop', 'next', 'previous'].includes(action))
        await trackStop.cancel(signal);
      if (action === 'pause') await trackStop.suspend(signal);
      onEvent({
        action: 'music:' + action,
        outcome: 'started',
        message: selected ? selected.name : action,
      });
      let commandTimedOut = false;
      try {
        await adapter().command(
          action === 'volumeAdjust' ? 'volume' : action,
          { ...input, uri, value: applied },
          signal,
        );
      } catch (e) {
        if (signal?.aborted) throw signal.reason;
        if (['play', 'resume'].includes(action) && e.code === 'MUSIC_COMMAND_TIMEOUT')
          commandTimedOut = true;
        else throw e;
      }
      if (duck && ['volume', 'volumeAdjust'].includes(action)) {
        duck.baseline = value;
        duck.level = applied;
      }
      signal?.throwIfAborted();
      let state;
      try {
        state = await snapshot(signal);
      } catch (e) {
        if (signal?.aborted) throw signal.reason;
      }
      const playingRequested = (state) =>
        state?.state === 'playing' &&
        !!state.current.uri &&
        (input.shuffle === undefined || state.shuffle === input.shuffle) &&
        (action === 'resume' ||
          (selected.mediaType === 'track'
            ? state.current.uri === uri
            : state.sources.some((s) => s.uri === uri)));
      const transportConfirmed = (state) =>
        action === 'pause'
          ? state?.state === 'paused'
          : action === 'stop'
            ? ['idle', 'stopped'].includes(state?.state)
            : playingRequested(state);
      if (['play', 'resume', 'pause', 'stop'].includes(action))
        for (let attempt = 0; attempt < 5 && !transportConfirmed(state); attempt++) {
          await new Promise((r) => setTimeout(r, 300));
          signal?.throwIfAborted();
          try {
            state = await snapshot(signal);
          } catch (e) {
            if (signal?.aborted) throw signal.reason;
            break;
          }
        }
      if (action === 'resume' && trackStop.active()) await trackStop.sync(signal);
      let confirmed = false;
      if (state) {
        if (['pause', 'stop', 'resume'].includes(action)) confirmed = transportConfirmed(state);
        else if (['volume', 'volumeAdjust'].includes(action))
          confirmed = state.player.volume === applied;
        else if (action === 'shuffle') confirmed = state.shuffle === input.enabled;
        else if (action === 'play') confirmed = playingRequested(state);
        else if (action === 'enqueue')
          confirmed = selected.mediaType === 'track' && state.items.some((i) => i.uri === uri);
        else if (['next', 'previous'].includes(action))
          confirmed = !!state.current.uri && state.current.uri !== before.current.uri;
      }
      const label = {
        play: 'Playback',
        enqueue: 'Queue addition',
        resume: 'Resume',
        pause: 'Pause',
        stop: 'Stop',
        next: 'Next track',
        previous: 'Previous track',
        shuffle: 'Shuffle ' + (input.enabled ? 'on' : 'off'),
        volume: 'Music volume ' + value,
        volumeAdjust: 'Music volume ' + value,
      }[action];
      const message = confirmed
        ? selected
          ? (action === 'enqueue' ? 'Queued ' : input.shuffle ? 'Playing shuffled: ' : 'Playing ') +
            selected.name +
            '.'
          : action === 'shuffle'
            ? 'Shuffle ' +
              (input.enabled ? 'enabled' : 'disabled') +
              '.' +
              (state.state !== 'playing'
                ? ' Music is not playing; changing shuffle did not start it.'
                : '')
            : action === 'resume' && input.shuffle
              ? 'Music is playing with shuffle on.'
              : label + ' confirmed.'
        : label +
          ' requested' +
          (selected ? ' for ' + selected.name : '') +
          '. ' +
          (commandTimedOut ? 'The startup response timed out. ' : '') +
          'The player has not confirmed the final result yet.';
      onEvent({
        action: 'music:' + action,
        outcome: confirmed ? 'confirmed' : 'requested',
        message,
      });
      return result(action, message, { confirmed, snapshot: state });
    });
  }
  async function request(textValue, { signal, allowBare = false, scope = 'default' } = {}) {
    await initialization;
    prune();
    const choice = /^(?:play |choose |pick )?(?:number |option )?(\d{1,2})[.!?]*$/i.exec(
      String(textValue).trim(),
    );
    const previous = pending.get(scope);
    let cmd;
    if (choice && previous) {
      const selection = previous.choices[Number(choice[1]) - 1];
      if (!selection)
        return {
          kind: 'clarify',
          music: true,
          reply: 'Choose one of the listed music results.',
          results: [],
        };
      cmd = {
        action: previous.action,
        selection: selection.id,
        ...(previous.shuffle !== undefined ? { shuffle: previous.shuffle } : {}),
      };
    } else cmd = parseMusicRequest(textValue, { allowBare });
    if (!cmd)
      return isMusicControlRequest(textValue)
        ? {
            kind: 'clarify',
            music: true,
            ...(isDeferredMusicRequest(textValue) ? { musicConfirmation: 'stopAfterCurrent' } : {}),
            reply: isDeferredMusicRequest(textValue)
              ? 'I heard a request to start music after this song. Did you mean stop the music when the current song finishes? Nothing was scheduled.'
              : 'I’ll use Apple Music through Stella’s speakers. Do you want to play something, change playback, adjust music volume, or manage the queue?',
            results: [],
          }
        : null;
    if (!ready()) return result(cmd.action, unavailable(), { ok: false, error: unavailable() });
    try {
      if (cmd.action === 'status') {
        const state = await snapshot(signal);
        return {
          kind: 'answer',
          music: true,
          reply: state.current.name
            ? (state.state === 'playing'
                ? 'Playing '
                : state.state === 'paused'
                  ? 'Paused: '
                  : 'Current track: ') +
              state.current.name +
              (state.current.artist ? ' by ' + state.current.artist : '') +
              '.'
            : 'No current music track was reported.',
          musicStatus: state,
          results: [],
        };
      }
      if (cmd.query) {
        let choices = await search(cmd, signal),
          exact = matches(choices, cmd.query, cmd.mediaType);
        if (!exact.length && cmd.mediaType === 'playlist') {
          const alternate = cmd.query.replace(/['’]/g, '').replace(/\bright now\b/gi, 'RN');
          if (normalize(alternate) !== normalize(cmd.query)) {
            const extra = await search({ ...cmd, query: alternate }, signal);
            for (const item of extra)
              if (!choices.some((c) => c.uri === item.uri)) choices.push(item);
            exact = matches(choices, cmd.query, cmd.mediaType);
          }
        }
        if (exact.length === 1)
          cmd = {
            action: cmd.action,
            selection: exact[0].id,
            ...(cmd.shuffle !== undefined ? { shuffle: cmd.shuffle } : {}),
          };
        else {
          pending.set(scope, {
            action: cmd.action,
            shuffle: cmd.shuffle,
            choices,
            expiresAt: now() + 120000,
          });
          return {
            kind: 'clarify',
            music: true,
            reply: choices.length
              ? 'Which one? ' +
                choices
                  .slice(0, 5)
                  .map(
                    (c, i) =>
                      i +
                      1 +
                      '. ' +
                      c.name +
                      (c.artist ? ' by ' + c.artist : '') +
                      ' (' +
                      c.mediaType +
                      ')',
                  )
                  .join('; ') +
                '.'
              : 'No matching Apple Music results. Check the title or Apple Music connection in Music Assistant.',
            choices: choices.slice(0, 5),
            results: [],
          };
        }
      }
      const out = await execute(cmd, { signal });
      pending.delete(scope);
      return out;
    } catch (e) {
      if (signal?.aborted) throw signal.reason;
      onEvent({ action: 'music:' + cmd.action, outcome: 'failed', message: e.message });
      return result(cmd.action, e.message, { ok: false, error: e.message });
    }
  }
  async function focus({ clientId, active }, signal) {
    await initialization;
    if (
      typeof clientId !== 'string' ||
      !/^[a-zA-Z0-9_-]{8,100}$/.test(clientId) ||
      typeof active !== 'boolean'
    )
      throw Error('Invalid music focus request.');
    for (const [id, until] of leases) if (until <= now()) leases.delete(id);
    if (active) {
      if (leases.size >= 32 && !leases.has(clientId)) throw Error('Too many music focus clients.');
      leases.set(clientId, now() + 8000);
    } else leases.delete(clientId);
    if (ready() && config.ducking) await syncFocus(signal);
    return { ok: true, ducked: !!duck };
  }
  async function syncFocus(signal) {
    return serial(async () => {
      for (const [id, until] of leases) if (until <= now()) leases.delete(id);
      if (!ready() || !config.ducking) return;
      const active = leases.size > 0;
      if (active && !duck) {
        const s = await snapshot(signal),
          v = s.player.volume;
        if (v !== null && v > config.duckVolume && s.state === 'playing' && !s.player.muted) {
          await adapter().command('volume', { value: config.duckVolume }, signal);
          duck = { baseline: v, level: config.duckVolume };
        }
      } else if (!active && duck) {
        const previous = duck,
          s = await snapshot(signal);
        if (s.player.volume === previous.level && !s.player.muted)
          await adapter().command('volume', { value: previous.baseline }, signal);
        duck = null;
      }
    });
  }
  const timer = setInterval(() => {
    if (closed || busy) return;
    if (duck) syncFocus().catch(() => {});
    if (trackStop.active() && ready()) serial(() => trackStop.sync()).catch(() => {});
  }, pollMs);
  timer.unref?.();
  return {
    status,
    configure,
    refresh,
    players,
    search,
    execute,
    request,
    focus,
    parse: parseMusicRequest,
    clear(scope) {
      pending.delete(scope);
    },
    active: () => busy > 0,
    close() {
      closed = true;
      clearInterval(timer);
      leases.clear();
    },
    defaults: DEFAULTS,
  };
}
module.exports = { createMusic, DEFAULTS, media };
