(() => {
  const el = (tag, text, cls) => {
    const e = document.createElement(tag);
    if (text !== undefined) e.textContent = text;
    if (cls) e.className = cls;
    return e;
  };
  const request = async (url, body) => {
    const r = await fetch(
      url,
      body === undefined
        ? {}
        : {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
          },
    );
    const d = await r.json();
    if (!r.ok) throw Error(d.error || 'Request failed');
    return d;
  };
  const notice = document.querySelector('#notice');
  notice.textContent = 'Loading TV status…';
  const button = (text, fn) => {
    const b = el('button', text);
    b.type = 'button';
    b.onclick = async () => {
      b.disabled = true;
      try {
        await fn();
      } catch (e) {
        notice.textContent = e.message;
      } finally {
        b.disabled = false;
      }
    };
    return b;
  };
  const send = async (tv, action, value, url) => {
    notice.textContent = 'Sending to ' + (tv === 'both' ? 'both TVs' : tv + ' TV') + '…';
    const d = await request('/api/command', { tv, action, value, url });
    if (d.results?.some((r) => !r.ok)) throw Error(d.results.find((r) => !r.ok).error);
    notice.textContent =
      d.message ||
      d.results?.map((r) => `${r.tv}: ${r.message || 'Command sent'}`).join(' · ') ||
      'Done.';
    window.dispatchEvent(new Event('cc:refresh'));
    return d;
  };
  const wrap = (title, node, cls = '') => {
    const d = el('details', undefined, 'card disclosure ' + cls);
    d.append(el('summary', title), node);
    return d;
  };
  const cards = document.querySelector('#cards'),
    main = cards.parentElement;
  const voice = document.querySelector('#speak').closest('section'),
    help = el('details', undefined, 'voice-help');
  help.append(el('summary', 'Voice examples & options'));
  for (const p of [...voice.querySelectorAll(':scope > p')]) help.append(p);
  const targetLabel = voice.querySelector('label[for=voice-target]');
  targetLabel.classList.add('voice-target-inline');
  targetLabel.append(document.querySelector('#voice-target'));
  voice.querySelector('.heading').insertBefore(targetLabel, document.querySelector('#speak'));
  help.append(
    el(
      'p',
      'New: stop the current routine; clear queued commands on top TV; pause ad skipping on top TV for 30 minutes; resume ad skipping on bottom TV. A command already sent may finish before stopping.',
    ),
  );
  const aiOptions = document.querySelector('#ai-enabled')?.closest('label');
  if (aiOptions) help.append(aiOptions);
  const subcontrols = el('div', undefined, 'voice-subcontrols');
  subcontrols.append(voice.querySelector('details'), help);
  voice.append(subcontrols);
  voice.classList.add('compact-voice');
  main.insertBefore(voice, cards);
  const management = wrap(
    'Routines, timers, apps & recent activity',
    document.querySelector('#features'),
    'management',
  );
  cards.after(management);
  const saved = [...document.querySelectorAll('section')].find(
    (s) => s.querySelector('h2')?.textContent === 'Saved video bin',
  );
  const savedWrap = wrap('Saved video library', saved, 'library');
  management.after(savedWrap);
  const settingsBody = el('div'),
    settings = wrap('Settings & advanced controls', settingsBody, 'settings');
  savedWrap.after(settings);
  const account = document.querySelector('#chat-connect').closest('section');
  account.classList.add('inner-card');
  settingsBody.append(account);
  const globalAds = document.querySelector('#auto-skip').closest('section');
  globalAds.classList.add('inner-card');
  settingsBody.append(globalAds);
  const both = document.querySelector('section.both');
  settingsBody.append(wrap('Remote controls for both TVs', both));
  const inputHelp = [...main.children].find(
    (e) => e.tagName === 'P' && e.textContent.startsWith('Inputs:'),
  );
  if (inputHelp) settingsBody.append(inputHelp);
  const quick = el('section', undefined, 'quick-global');
  quick.setAttribute('aria-label', 'Quick routines');
  const openPanel = (key, tv) => {
    management.open = true;
    window.dispatchEvent(new CustomEvent('cc:open-panel', { detail: tv ? { key, tv } : key }));
    management.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };
  quick.append(
    button('Night mode · both TVs', () => send('both', 'nightMode')),
    button('Quiet mode · both TVs', () => send('both', 'routineRun', undefined, 'Quiet mode')),
    button('Sleep timers', () => openPanel('timers')),
    button('Manage routines', () => openPanel('routines')),
  );
  main.insertBefore(quick, cards);
  main.insertBefore(notice, cards);
  const operations = el('div', undefined, 'operations-bar'),
    operationText = el('span', 'No routine running.');
  const stopRoutine = button('Stop routine / AI', async () => {
    const d = await request('/api/operations', { tv: 'both', scope: 'all', kind: 'plan' });
    notice.textContent = d.message;
    await loadOperations();
  });
  operations.append(operationText, stopRoutine);
  quick.append(operations);
  const controls = {};
  for (const tv of ['top', 'bottom']) {
    const card = document.querySelector('#status-' + tv).closest('section'),
      heading = card.querySelector('.heading'),
      status = card.querySelector('.live-details'),
      remote = el('details', undefined, 'remote-controls');
    remote.append(el('summary', 'Remote & input controls'));
    for (const child of [...card.children])
      if (child !== heading && child !== status) remote.append(child);
    card.append(status);
    card.append(remote);
    const reconnect = button('Reconnect TV', () => send(tv, 'reconnect'));
    reconnect.hidden = true;
    const area = el('div', undefined, 'tv-quick'),
      volume = el('input'),
      volumeText = el('span', 'Volume unavailable'),
      volumeLabel = el('label');
    volume.type = 'range';
    volume.min = '0';
    volume.max = '100';
    volume.step = '1';
    volume.disabled = true;
    volume.setAttribute('aria-label', (tv === 'top' ? 'Top' : 'Bottom') + ' TV volume');
    volumeLabel.className = 'volume-slider';
    volumeLabel.append(volumeText, volume);
    let volumeBusy = false,
      lastVolume = null,
      volumeTimer;
    volume.oninput = () => (volumeText.textContent = 'Volume ' + volume.value);
    volume.onchange = () => {
      clearTimeout(volumeTimer);
      volumeTimer = setTimeout(async () => {
        volumeBusy = true;
        volume.disabled = true;
        try {
          const d = await send(tv, 'volumeSet', Number(volume.value));
          const actual = d.results?.find((r) => r.tv === tv)?.volume;
          if (Number.isFinite(actual)) {
            lastVolume = actual;
            volume.value = actual;
            volumeText.textContent = 'Volume ' + actual;
          }
        } catch (e) {
          notice.textContent = e.message;
          if (lastVolume !== null) {
            volume.value = lastVolume;
            volumeText.textContent = 'Volume ' + lastVolume;
          }
        } finally {
          volumeBusy = false;
          volume.disabled = lastVolume === null;
        }
      }, 250);
    };
    const playback = el('div', undefined, 'row');
    playback.append(
      button('Resume', () => send(tv, 'play')),
      button('Pause', () => send(tv, 'pause')),
      button('Random saved', () => send(tv, 'savedRandom')),
      button('Recommendations', () => send(tv, 'recommendedPlay', undefined, 'random')),
    );
    const favorites = el('div', undefined, 'row favorite-apps');
    favorites.setAttribute('aria-label', (tv === 'top' ? 'Top' : 'Bottom') + ' TV favorite apps');
    const adArea = el('div', undefined, 'per-tv-ads'),
      adToggle = el('input'),
      adLabel = el('label', 'Skip YouTube ads '),
      adText = el('small', 'Checking monitor…');
    adToggle.type = 'checkbox';
    adToggle.setAttribute('aria-label', (tv === 'top' ? 'Top' : 'Bottom') + ' TV ad skipping');
    adLabel.append(adToggle);
    const configure = async (body) => {
      const d = await request('/api/ad-skip', { tv, ...body });
      renderAds(d);
      notice.textContent = 'Ad skipping updated for ' + tv + ' TV.';
    };
    adToggle.onchange = () => {
      adToggle.disabled = true;
      configure({ enabled: adToggle.checked })
        .catch((e) => (notice.textContent = e.message))
        .finally(() => (adToggle.disabled = false));
    };
    const pause = button('Pause ads 30 min', () => configure({ pauseMinutes: 30 })),
      resume = button('Resume ad skipping', () => configure({ resume: true }));
    adArea.append(adLabel, pause, resume, adText);
    const queueArea = el('div', undefined, 'queue-controls'),
      queueText = el('small', 'No controls waiting.'),
      clear = button('Clear queued', async () => {
        const d = await request('/api/operations', { tv, scope: 'queued' });
        notice.textContent = d.message;
        await loadOperations();
      }),
      stop = button('Stop action', async () => {
        const d = await request('/api/operations', { tv, scope: 'running' });
        notice.textContent = d.message;
        await loadOperations();
      });
    queueArea.append(queueText, clear, stop);
    area.append(reconnect, volumeLabel, playback, favorites, adArea, queueArea);
    card.insertBefore(area, remote);
    controls[tv] = {
      volume,
      volumeText,
      adToggle,
      adText,
      pause,
      resume,
      clear,
      stop,
      queueText,
      favorites,
      updateVolume(s) {
        reconnect.hidden = s.connection === 'device';
        lastVolume = Number.isInteger(s.volume) && s.connection === 'device' ? s.volume : null;
        if (!volumeBusy && document.activeElement !== volume) {
          volume.disabled = lastVolume === null;
          if (lastVolume !== null) {
            volume.value = lastVolume;
            volumeText.textContent = 'Volume ' + lastVolume;
          } else volumeText.textContent = 'Volume unavailable';
        }
      },
    };
  }
  function renderAds(data) {
    for (const tv of ['top', 'bottom']) {
      const c = controls[tv],
        s = data.tvs[tv];
      if (!c || !s) continue;
      c.adToggle.checked = s.enabled;
      c.adText.textContent =
        s.enabled && s.pauseUntil > Date.now()
          ? 'Ad skipping paused until ' + new Date(s.pauseUntil).toLocaleTimeString()
          : s.message;
      c.pause.disabled = !s.enabled;
      c.resume.hidden = s.enabled && s.pauseUntil <= Date.now();
    }
  }
  async function loadAds() {
    renderAds(await request('/api/ad-skip'));
  }
  async function loadFavorites() {
    for (const tv of ['top', 'bottom']) {
      const d = await request('/api/apps?tv=' + tv),
        area = controls[tv].favorites;
      area.replaceChildren();
      for (const app of d.apps.filter((a) => a.favorite))
        area.append(
          button(app.name, () =>
            send(
              tv,
              app.package === 'com.amazon.firetv.youtube' ? 'youtube' : 'appOpen',
              undefined,
              app.package,
            ),
          ),
        );
      area.append(button('Edit favorites', () => openPanel('apps', tv)));
    }
  }
  async function loadOperations() {
    const d = await request('/api/operations');
    const plans = d.jobs.filter((j) => j.kind === 'plan');
    operationText.textContent = plans.length
      ? plans.map((p) => p.label + ' · ' + p.state).join(' · ')
      : '';
    for (const tv of ['top', 'bottom']) {
      const jobs = d.jobs.filter((j) => j.targets.includes(tv)),
        c = controls[tv];
      c.clear.disabled = !jobs.some((j) => j.state === 'queued');
      c.stop.disabled = !jobs.some((j) => j.state === 'running');
      c.queueText.textContent = jobs.length
        ? jobs.map((j) => j.label + ' · ' + j.state).join(' · ')
        : 'No controls waiting.';
    }
  }
  window.addEventListener('cc:live', (e) => {
    if (notice.textContent === 'Loading TV status…') notice.textContent = '';
    for (const tv of ['top', 'bottom']) controls[tv].updateVolume(e.detail[tv]);
  });
  window.addEventListener('cc:apps-changed', () =>
    loadFavorites().catch((e) => (notice.textContent = e.message)),
  );
  document
    .querySelector('#refresh')
    .addEventListener('click', () => window.dispatchEvent(new Event('cc:refresh')));
  window.addEventListener('cc:refresh', () =>
    Promise.all([loadAds(), loadOperations()]).catch(() => {}),
  );
  Promise.all([loadAds(), loadFavorites(), loadOperations()]).catch(
    (e) => (notice.textContent = e.message),
  );
  setInterval(() => Promise.all([loadAds(), loadOperations()]).catch(() => {}), 3000);
})();
