const { randomUUID } = require('node:crypto');
function localUrl(value) {
  let u;
  try {
    u = new URL(value);
  } catch {
    throw Error('Enter a Music Assistant address such as http://localhost:8095.');
  }
  const h = u.hostname,
    n = h.split('.').map(Number),
    privateV4 =
      n.length === 4 &&
      n.every((x) => Number.isInteger(x) && x >= 0 && x <= 255) &&
      (n[0] === 10 ||
        n[0] === 127 ||
        (n[0] === 192 && n[1] === 168) ||
        (n[0] === 172 && n[1] >= 16 && n[1] <= 31));
  if (
    !['http:', 'https:'].includes(u.protocol) ||
    u.username ||
    u.password ||
    u.search ||
    u.hash ||
    !['', '/'].includes(u.pathname) ||
    !(h === 'localhost' || privateV4)
  )
    throw Error(
      'Use a local IP address or localhost, with no password, path or query in the address.',
    );
  if (u.protocol === 'http:' && h !== 'localhost' && n[0] !== 127)
    throw Error('Use HTTPS for Music Assistant over the network, or run it on localhost.');
  return u.origin;
}
function createMusicAssistant({
  url,
  token,
  playerId,
  provider = 'apple_music',
  fetcher = fetch,
  timeoutMs = 8000,
} = {}) {
  const base = localUrl(url);
  async function call(command, args = {}, signal, requestTimeout = timeoutMs) {
    signal?.throwIfAborted();
    let r;
    try {
      r = await fetcher(base + '/api', {
        method: 'POST',
        redirect: 'error',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
        body: JSON.stringify({ message_id: randomUUID(), command, args }),
        signal: signal
          ? AbortSignal.any([signal, AbortSignal.timeout(requestTimeout)])
          : AbortSignal.timeout(requestTimeout),
      });
    } catch (e) {
      if (signal?.aborted) throw signal.reason;
      const error = Error(
        'Music Assistant could not be reached. Check its address and connection. A timed-out command may still have reached the player.',
      );
      error.code = ['TimeoutError', 'AbortError'].includes(e.name)
        ? 'MUSIC_COMMAND_TIMEOUT'
        : 'MUSIC_UNREACHABLE';
      throw error;
    }
    if ([401, 403].includes(r.status))
      throw Error(
        'Music Assistant access expired or lacks permission. Sign in there and update Stella’s access token on the host.',
      );
    if (!r.ok)
      throw Error(
        r.status === 404
          ? 'The selected music player is unavailable. Choose an available player.'
          : r.status === 503
            ? 'Finish Music Assistant setup and connect Apple Music there first.'
            : 'Music Assistant rejected the request (HTTP ' +
              r.status +
              '). Check its Apple Music sign-in and player.',
      );
    let bytes = 0,
      parts = [];
    for await (const part of r.body) {
      bytes += part.length;
      if (bytes > 1024 * 1024) throw Error('Music Assistant returned too much data.');
      parts.push(Buffer.from(part));
    }
    let data;
    try {
      data = JSON.parse(Buffer.concat(parts).toString('utf8') || 'null');
    } catch {
      throw Error('Music Assistant returned an invalid reply.');
    }
    return data;
  }
  return {
    getStopTimer: (signal) => call('players/sleep_timer/get', { player_id: playerId }, signal),
    setStopTimer: (seconds, signal) =>
      call('players/sleep_timer/set', { player_id: playerId, seconds }, signal),
    clearStopTimer: (signal) => call('players/sleep_timer/clear', { player_id: playerId }, signal),
    players: (signal) => call('players/all', {}, signal),
    search: ({ query, mediaType = 'auto' }, signal) =>
      call(
        'music/search',
        {
          search_query: query,
          media_types:
            mediaType === 'auto' ? ['track', 'artist', 'album', 'playlist'] : [mediaType],
          limit: 10,
          providers: ['library', provider],
        },
        signal,
      ),
    async snapshot(signal) {
      const players = await call('players/all', {}, signal),
        player = players.find?.((p) => p.player_id === playerId);
      if (!player || player.available === false)
        throw Error('The selected music player is unavailable.');
      const queue = await call('player_queues/get_active_queue', { player_id: playerId }, signal);
      const queueId = queue?.queue_id || playerId;
      const items = queue
        ? await call(
            'player_queues/items',
            { queue_id: queueId, limit: 30, offset: Math.max(0, queue.current_index || 0) },
            signal,
          )
        : [];
      return { player, queue, items, queueId };
    },
    async command(action, input, signal) {
      if (action === 'volume')
        return call(
          'players/cmd/volume_set',
          { player_id: playerId, volume_level: input.value },
          signal,
        );
      const queue = await call('player_queues/get_active_queue', { player_id: playerId }, signal),
        queue_id = queue?.queue_id || playerId;
      if (['play', 'enqueue'].includes(action))
        return call(
          'player_queues/play_media',
          {
            queue_id,
            media: input.uri,
            option: action === 'enqueue' ? 'add' : 'replace',
            ...(action === 'play' && typeof input.shuffle === 'boolean'
              ? { shuffle: input.shuffle }
              : {}),
          },
          signal,
          Math.max(timeoutMs, 30000),
        );
      if (action === 'resume' && input.shuffle === true)
        await call('player_queues/shuffle', { queue_id, shuffle_enabled: true }, signal);
      if (action === 'shuffle')
        return call('player_queues/shuffle', { queue_id, shuffle_enabled: input.enabled }, signal);
      const commands = {
        resume: 'play',
        pause: 'pause',
        stop: 'stop',
        next: 'next',
        previous: 'previous',
      };
      if (!commands[action]) throw Error('Unsupported music action.');
      return call('player_queues/' + commands[action], { queue_id }, signal);
    },
  };
}
module.exports = { createMusicAssistant, localUrl };
