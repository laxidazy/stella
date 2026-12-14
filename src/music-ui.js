(() => {
  const el = (tag, text, cls) => {
    const e = document.createElement(tag);
    if (text !== undefined) e.textContent = text;
    if (cls) e.className = cls;
    return e;
  };
  const clientId = crypto.randomUUID(),
    focusSources = new Set();
  let state = null,
    busy = false,
    choicesUntil = 0,
    focusActive = false,
    loading = false;
  async function api(route, input) {
    const r = await fetch(
      '/api/music/' + route,
      input === undefined
        ? {}
        : {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(input),
          },
    );
    const d = await r.json();
    if (!r.ok) throw Error(d.error || 'The music request failed.');
    return d;
  }
  function sendFocus() {
    const active = !document.hidden && focusSources.size > 0;
    if (!state?.config.enabled || !state.config.ducking || !state.tokenConfigured) {
      focusActive = false;
      return;
    }
    if (!active && !focusActive) return;
    focusActive = active;
    api('focus', { clientId, active }).catch(() => {});
  }
  window.StellaMusicFocus = (source, active) => {
    if (active) focusSources.add(source);
    else focusSources.delete(source);
    sendFocus();
  };
  const focusTimer = setInterval(() => {
    if (focusSources.size || focusActive) sendFocus();
  }, 2500);
  document.addEventListener('visibilitychange', sendFocus);
  window.addEventListener('pagehide', () => {
    clearInterval(focusTimer);
    clearInterval(statusTimer);
    if (focusActive)
      navigator.sendBeacon(
        '/api/music/focus',
        new Blob([JSON.stringify({ clientId, active: false })], { type: 'application/json' }),
      );
  });
  const root = el('section', undefined, 'card stella-music');
  root.id = 'stella-music';
  root.setAttribute('aria-labelledby', 'music-title');
  const title = el('h2', 'Music');
  title.id = 'music-title';
  const heading = el('div', undefined, 'heading');
  heading.append(title);
  const refresh = el('button', 'Check connection');
  refresh.type = 'button';
  heading.append(refresh);
  root.append(
    heading,
    el('p', 'Apple Music for Stella · songs, artists, albums and your playlists.'),
  );
  const status = el('p', 'Checking music setup…', 'music-connection'),
    nowPlaying = el('p', 'No music player connected.', 'music-now-playing'),
    feedback = el('p', undefined, 'settings-hint');
  feedback.setAttribute('role', 'status');
  feedback.setAttribute('aria-live', 'polite');
  root.append(status, nowPlaying);
  const controls = el('div', undefined, 'row'),
    buttons = [];
  function button(label, action) {
    const b = el('button', label);
    b.type = 'button';
    b.disabled = true;
    b.onclick = () => work(() => api('execute', action()));
    buttons.push(b);
    controls.append(b);
    return b;
  }
  button('Previous', () => ({ action: 'previous' }));
  button('Resume', () => ({ action: 'resume' }));
  button('Pause', () => ({ action: 'pause' }));
  button('Next', () => ({ action: 'next' }));
  button('Stop music', () => ({ action: 'stop' }));
  button('Stop after this song', () => ({ action: 'stopAfterCurrent' }));
  button('Cancel scheduled stop', () => ({ action: 'cancelStopAfterCurrent' }));
  const shuffle = button('Shuffle on', () => ({
    action: 'shuffle',
    enabled: !state?.snapshot?.shuffle,
  }));
  root.append(controls);
  const searchForm = el('form', undefined, 'music-search');
  const queryLabel = el('label', 'Find music'),
    query = el('input');
  query.id = 'music-query';
  query.maxLength = 300;
  query.placeholder = 'Song, artist, album or playlist';
  query.required = true;
  queryLabel.htmlFor = query.id;
  queryLabel.append(query);
  const kind = el('select');
  kind.id = 'music-type';
  for (const [value, name] of [
    ['auto', 'All music'],
    ['track', 'Songs'],
    ['artist', 'Artists'],
    ['album', 'Albums'],
    ['playlist', 'Playlists'],
  ])
    kind.append(new Option(name, value));
  const kindLabel = el('label', 'Search for');
  kindLabel.htmlFor = kind.id;
  kindLabel.append(kind);
  const searchButton = el('button', 'Search Apple Music');
  searchButton.type = 'submit';
  searchButton.disabled = true;
  buttons.push(searchButton);
  searchForm.append(queryLabel, kindLabel, searchButton);
  root.append(searchForm);
  const results = el('div', undefined, 'music-choices');
  results.setAttribute('aria-label', 'Music search results');
  results.setAttribute('role', 'list');
  root.append(results);
  const volumeForm = el('form', undefined, 'music-volume'),
    volumeLabel = el('label', 'Music volume (0–100)'),
    volume = el('input');
  volume.type = 'number';
  volume.min = '0';
  volume.max = '100';
  volume.step = '1';
  volume.value = '30';
  volume.id = 'music-volume';
  volumeLabel.htmlFor = volume.id;
  volumeLabel.append(volume);
  const volumeButton = el('button', 'Set music volume');
  volumeButton.type = 'submit';
  volumeButton.disabled = true;
  buttons.push(volumeButton);
  volumeForm.append(volumeLabel, volumeButton);
  root.append(volumeForm, feedback);
  const queueDetails = el('details'),
    queueTitle = el('summary', 'Music queue'),
    queue = el('ol');
  queueDetails.append(queueTitle, queue);
  root.append(queueDetails);
  const setup = el('details', undefined, 'music-setup');
  setup.append(el('summary', 'Music connection & listening volume'));
  root.append(setup);
  const host = location.protocol === 'http:' && ['localhost'].includes(location.hostname);
  setup.append(
    el(
      'p',
      'Connect Apple Music inside Music Assistant on the Pi, then enter its server and player here. The earlier browser playback test did not connect this music player.',
      'settings-hint',
    ),
  );
  if (!host)
    setup.append(
      el(
        'p',
        'Manage the music connection on the host computer. Paired phones can use the music controls.',
        'settings-hint',
      ),
    );
  const form = el('form'),
    fields = {};
  function field(key, label, type = 'text', placeholder = '') {
    const wrap = el('label', label),
      input = el('input');
    input.type = type;
    input.id = 'music-setting-' + key;
    input.placeholder = placeholder;
    input.disabled = !host;
    wrap.htmlFor = input.id;
    wrap.append(input);
    form.append(wrap);
    fields[key] = input;
    return input;
  }
  field('url', 'Music Assistant address', 'url', 'http://localhost:8095');
  field('playerId', 'Player ID');
  field('provider', 'Apple Music provider ID', 'text', 'apple_music');
  const token = field('token', 'Music Assistant access token', 'password');
  token.autocomplete = 'off';
  token.maxLength = 12000;
  form.append(
    el(
      'small',
      'Use a limited Music Assistant token for library reading and player/queue control. This is not your Apple password. Tokens entered here are encrypted on this host and restored after restart. Changing the server address clears its saved token.',
    ),
  );
  field('enabled', 'Enable music playback', 'checkbox');
  field('ducking', 'Lower music while Stella listens or speaks', 'checkbox');
  const duckVolume = field('duckVolume', 'Listening volume (0–30)', 'number');
  duckVolume.min = 0;
  duckVolume.max = 30;
  duckVolume.step = 1;
  const configButtons = el('div', undefined, 'row'),
    save = el('button', 'Save music connection');
  save.type = 'submit';
  save.disabled = !host;
  configButtons.append(save);
  const players = el('button', 'Find players');
  players.type = 'button';
  players.disabled = !host;
  configButtons.append(players);
  const forget = el('button', 'Forget access token');
  forget.type = 'button';
  forget.disabled = !host;
  configButtons.append(forget);
  const playersList = el('div', undefined, 'music-players');
  form.append(configButtons, playersList);
  setup.append(
    form,
    el(
      'p',
      'Playback stays disabled until you configure it. Optional listening volume restores only if the player still reports Stella’s lowered level; another volume change or mute is respected. The Pi’s audio and microphone behavior still need a hardware test.',
      'settings-hint',
    ),
  );
  function update() {
    if (!state) return;
    status.textContent = state.message;
    status.dataset.state = state.connection;
    const s = state.snapshot;
    nowPlaying.textContent = s
      ? s.current.name
        ? (s.state === 'playing' ? 'Playing' : s.state === 'paused' ? 'Paused' : 'Current track') +
          ': ' +
          s.current.name +
          (s.current.artist ? ' · ' + s.current.artist : '') +
          ' · ' +
          s.player.name
        : 'No current track reported · ' + s.player.name
      : 'No current playback information.';
    if (state.stopAfterCurrent)
      nowPlaying.textContent +=
        ' · Stops after this song' +
        (state.stopAfterCurrent.paused ? ' (waiting for resume)' : '') +
        (state.stopAfterCurrent.error ? ' · Timer check: ' + state.stopAfterCurrent.error : '');
    for (const b of buttons) b.disabled = busy || !state.ready;
    shuffle.textContent = state.snapshot?.shuffle ? 'Shuffle off' : 'Shuffle on';
    queue.replaceChildren();
    for (const item of s?.items || [])
      queue.append(el('li', item.name + (item.artist ? ' · ' + item.artist : '')));
    if (!queue.children.length) queue.append(el('li', 'No queue reported.'));
    if (
      document.activeElement !== volume &&
      s?.player.volume !== null &&
      s?.player.volume !== undefined
    )
      volume.value = s.player.volume;
  }
  function fill() {
    for (const key of ['url', 'playerId', 'provider', 'duckVolume'])
      fields[key].value = state.config[key];
    for (const key of ['enabled', 'ducking']) fields[key].checked = state.config[key];
    token.placeholder = state.tokenConfigured
      ? 'Access token is set · leave blank to keep it'
      : 'Paste token on the host';
  }
  async function load(check = false) {
    if (loading) return;
    loading = true;
    try {
      state = await api('status' + (check ? '?refresh=1' : ''));
      update();
    } catch (e) {
      status.textContent = e.message;
    } finally {
      loading = false;
    }
  }
  async function work(fn) {
    if (busy) return;
    busy = true;
    update();
    feedback.textContent = 'Sending music request…';
    try {
      const d = await fn();
      feedback.textContent = d.reply || 'Music request finished.';
      window.dispatchEvent(new Event('music:refresh'));
    } catch (e) {
      feedback.textContent = e.message;
    } finally {
      busy = false;
      await load(true);
      update();
    }
  }
  function showChoices(choices) {
    results.replaceChildren();
    choicesUntil = choices.length ? Date.now() + 120000 : 0;
    for (const choice of choices) {
      const row = el('div', undefined, 'music-choice');
      row.setAttribute('role', 'listitem');
      row.append(
        el(
          'p',
          choice.name + (choice.artist ? ' · ' + choice.artist : '') + ' · ' + choice.mediaType,
        ),
      );
      for (const [label, action] of [
        ['Play', 'play'],
        ['Add to queue', 'enqueue'],
      ]) {
        const b = el('button', label);
        b.type = 'button';
        b.onclick = () => work(() => api('execute', { action, selection: choice.id }));
        row.append(b);
      }
      results.append(row);
    }
  }
  searchForm.onsubmit = async (e) => {
    e.preventDefault();
    if (busy || !state?.ready) return;
    busy = true;
    update();
    results.replaceChildren();
    feedback.textContent = 'Searching Apple Music…';
    try {
      const d = await api('search', { query: query.value.trim(), mediaType: kind.value });
      showChoices(d.choices);
      feedback.textContent = d.choices.length
        ? 'Choose Play or Add to queue. Searching does not start playback.'
        : 'No matching music results.';
    } catch (err) {
      feedback.textContent = err.message;
    } finally {
      busy = false;
      update();
    }
  };
  volumeForm.onsubmit = (e) => {
    e.preventDefault();
    work(() => api('execute', { action: 'volume', value: Number(volume.value) }));
  };
  form.onsubmit = async (e) => {
    e.preventDefault();
    save.disabled = true;
    try {
      state = await api('config', {
        url: fields.url.value.trim(),
        playerId: fields.playerId.value.trim(),
        provider: fields.provider.value.trim(),
        enabled: fields.enabled.checked,
        ducking: fields.ducking.checked,
        duckVolume: Number(fields.duckVolume.value),
        ...(token.value ? { token: token.value.trim() } : {}),
      });
      token.value = '';
      results.replaceChildren();
      fill();
      await load(true);
      feedback.textContent = 'Music settings saved. ' + state.message;
    } catch (err) {
      feedback.textContent = err.message;
    } finally {
      save.disabled = !host;
      update();
    }
  };
  players.onclick = async () => {
    players.disabled = true;
    playersList.replaceChildren();
    try {
      const d = await api('players', {});
      for (const p of d.players) {
        const b = el('button', p.name + (p.available ? '' : ' · unavailable'));
        b.type = 'button';
        b.disabled = !p.available;
        b.onclick = () => {
          fields.playerId.value = p.id;
          feedback.textContent = 'Selected ' + p.name + '. Save the music connection to use it.';
        };
        playersList.append(b);
      }
      if (!d.players.length)
        playersList.append(
          el('p', 'No players reported. Add the Pi audio player in Music Assistant.'),
        );
    } catch (e) {
      feedback.textContent = e.message;
    } finally {
      players.disabled = !host;
    }
  };
  forget.onclick = async () => {
    try {
      state = await api('config', { enabled: false, clearToken: true });
      token.value = '';
      fill();
      update();
      feedback.textContent = 'Music playback disabled and the saved token forgotten.';
    } catch (e) {
      feedback.textContent = e.message;
    }
  };
  refresh.onclick = () => load(true);
  window.addEventListener('music:refresh', () => load(true));
  window.addEventListener('music:result', (e) => {
    if (e.detail?.choices) showChoices(e.detail.choices);
    else if (e.detail?.kind === 'command') showChoices([]);
    load(true);
  });
  window.CCMusic = { hasChoices: () => choicesUntil > Date.now() };
  document.addEventListener('DOMContentLoaded', async () => {
    (document.querySelector('#stella') || document.querySelector('#cards')).after(root);
    await load();
    if (state) {
      fill();
      if (state.config.enabled) await load(true);
    }
  });
  const statusTimer = setInterval(() => {
    if (!document.hidden && state?.config.enabled && !busy) load(true);
  }, 10000);
})();
