(() => {
  const nativeFetch = window.fetch.bind(window),
    el = (tag, text, cls) => {
      const e = document.createElement(tag);
      if (text !== undefined) e.textContent = text;
      if (cls) e.className = cls;
      return e;
    };
  const context = window.createVoiceContext({ parse: (text, tv) => window.parseVoice(text, tv) });
  let prefs = { spoken: false, tone: true };
  try {
    prefs = { ...prefs, ...JSON.parse(localStorage.getItem('cc-voice-feedback') || '{}') };
  } catch {}
  const panel = el('section', undefined, 'command-feedback');
  panel.hidden = true;
  panel.setAttribute('aria-label', 'Command result');
  panel.setAttribute('role', 'status');
  panel.setAttribute('aria-live', 'polite');
  let audio, followup;
  function summary(data) {
    return window.summarizeStellaResults
      ? window.summarizeStellaResults(data)
      : data.results?.length
        ? data.results
            .map(
              (r) =>
                (r.tv === 'top' ? 'Top TV' : 'Bottom TV') +
                ': ' +
                (r.ok ? r.message || 'Request sent.' : r.error),
            )
            .join(' ')
        : data.message || data.error || 'Request finished.';
  }
  function speak(message) {
    if (window.StellaSpeech) return window.StellaSpeech.speak(message, { enabled: prefs.spoken });
    if (!prefs.spoken || !window.speechSynthesis || document.hidden) return;
    window.speechSynthesis.cancel();
    const text = new SpeechSynthesisUtterance(message.slice(0, 450));
    text.lang = 'en-US';
    text.rate = 1;
    window.speechSynthesis.speak(text);
  }
  function updateContext() {
    if (!followup) return;
    const c = context.current();
    followup.textContent = c
      ? 'Follow-ups: ' +
        (c.device === 'music'
          ? 'Music'
          : c.device === 'ambiguous'
            ? 'Name a device to continue'
            : c.device === 'xbox'
              ? 'Xbox media'
              : c.tv === 'both'
                ? 'Both TVs'
                : c.tv === 'top'
                  ? 'Top TV'
                  : 'Bottom TV')
      : 'Follow-ups use your default screen.';
  }
  function button(text, fn) {
    const b = el('button', text);
    b.type = 'button';
    b.onclick = async () => {
      b.disabled = true;
      try {
        await fn();
      } catch (e) {
        panel.append(el('p', e.message));
      } finally {
        b.disabled = false;
      }
    };
    return b;
  }
  async function post(url, body) {
    const response = await window.fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const data = await response.json();
    if (!response.ok) throw Error(data.error || 'Request failed.');
    return data;
  }
  function render(data, request, endpoint, { silent = false } = {}) {
    panel.replaceChildren();
    panel.hidden = false;
    const rows = data.results || [];
    const failed = rows.some((r) => !r.ok) || !!data.error,
      unverified = rows.some((r) => r.confirmation === 'unverified');
    panel.dataset.state = failed
      ? 'failed'
      : unverified
        ? 'unverified'
        : rows.length && rows.every((r) => r.confirmation === 'confirmed')
          ? 'confirmed'
          : 'requested';
    panel.append(
      el(
        'strong',
        failed
          ? 'Action needs attention'
          : unverified
            ? 'Waiting for confirmation'
            : panel.dataset.state === 'confirmed'
              ? 'Confirmed'
              : 'Request sent',
      ),
    );
    panel.append(el('p', summary(data)));
    for (const row of rows.filter(
      (r) =>
        r.ok && r.confirmation === 'requested' && ['mirrorStart', 'mirrorStop'].includes(r.action),
    ))
      if (row.message) panel.append(el('p', row.message));
    for (const row of rows.filter((r) => !r.ok || r.confirmation === 'unverified')) {
      const recovery = row.recovery || {};
      if (recovery.help) panel.append(el('p', recovery.help, 'recovery-help'));
      const actions = el('div', undefined, 'row');
      if (recovery.canReconnect)
        actions.append(
          button('Reconnect ' + row.tv + ' TV', () =>
            post('/api/command', { tv: row.tv, action: 'reconnect' }),
          ),
        );
      if (recovery.canRetry && endpoint === '/api/command' && request?.action === row.action)
        actions.append(
          button('Retry on ' + row.tv + ' TV', () =>
            post('/api/command', { ...request, tv: row.tv }),
          ),
        );
      if (
        recovery.canCheck &&
        ['home', 'play', 'pause', 'powerOn', 'powerDown', 'youtube'].includes(
          row.action || request?.action,
        )
      )
        actions.append(
          button('Check result', () =>
            post('/api/verify', { tv: row.tv, action: row.action || request.action }),
          ),
        );
      if (actions.children.length) panel.append(actions);
    }
    if (failed || unverified)
      panel.append(
        button('Refresh TV status', () => {
          window.dispatchEvent(new Event('cc:refresh'));
        }),
      );
    if (location.protocol === 'https:' && data.error && /pair this device/i.test(data.error)) {
      const link = el('a', 'Pair this device again');
      link.href = '/';
      panel.append(link);
    }
    panel.append(
      button('Dismiss', () => {
        panel.hidden = true;
      }),
    );
    if (!failed && !unverified && endpoint !== '/api/verify') {
      context.remember(request, data);
      updateContext();
    }
    if (endpoint !== '/api/verify') window.StellaActivity?.result('command', data);
    if (endpoint !== '/api/verify' && !silent) {
      const reply = window.Stella?.commandReply(data) || summary(data);
      speak(reply);
      window.Stella?.completeLocal(data, request, reply);
    }
  }
  // Observe only explicit command responses. Status polling and account requests
  // never generate spoken feedback or change conversational targeting.
  const observed = new Set([
    '/api/command',
    '/api/ai/command',
    '/api/routines/run',
    '/api/saved-bin/play',
    '/api/verify',
  ]);
  window.fetch = async (input, init) => {
    const url = new URL(
        typeof input === 'string' || input instanceof URL ? input : input.url,
        location.href,
      ),
      method = (init?.method || input?.method || 'GET').toUpperCase();
    if (url.origin !== location.origin || method !== 'POST' || !observed.has(url.pathname))
      return nativeFetch(input, init);
    let request = {};
    try {
      request = JSON.parse(init?.body || '{}');
    } catch {}
    window.StellaActivity?.set('command', {
      state: 'working',
      label: request.utterance || request.action || 'Device request',
    });
    try {
      const response = await nativeFetch(input, init);
      try {
        render(await response.clone().json(), request, url.pathname);
      } catch {}
      return response;
    } catch (e) {
      render(
        {
          error:
            'The request could not reach Command Center. Its result is unknown; check the TV before retrying.',
        },
        request,
        url.pathname,
      );
      throw e;
    }
  };
  window.CC = {
    context,
    post,
    summary,
    render,
    speak,
    updateContext,
    prepareAudio() {
      if (window.StellaLive?.isActive()) window.StellaLive.end('Switched to Speak command.');
      window.StellaSpeech?.stop();
      window.speechSynthesis?.cancel();
      try {
        const Audio = window.AudioContext || window.webkitAudioContext;
        if (!audio && Audio) audio = new Audio();
        audio?.resume().catch(() => {});
      } catch {}
    },
    listeningTone() {
      if (!prefs.tone || !audio) return;
      try {
        const o = audio.createOscillator(),
          g = audio.createGain();
        o.frequency.value = 660;
        g.gain.setValueAtTime(0.035, audio.currentTime);
        g.gain.exponentialRampToValueAtTime(0.001, audio.currentTime + 0.1);
        o.connect(g);
        g.connect(audio.destination);
        o.start();
        o.stop(audio.currentTime + 0.11);
      } catch {}
    },
    stopSpeech() {
      window.StellaSpeech?.stop();
      window.speechSynthesis?.cancel();
    },
  };
  document.addEventListener('DOMContentLoaded', () => {
    document.querySelector('#notice').after(panel);
    const voice = document.querySelector('#voice-state'),
      row = el('div', undefined, 'context-row');
    followup = el('span');
    row.append(
      followup,
      button('Clear memory', () => {
        context.clear();
        updateContext();
      }),
    );
    voice.after(row);
    updateContext();
    setInterval(updateContext, 10000);
    document
      .querySelector('.voice-help')
      ?.append(
        el(
          'p',
          'After a successful command, follow-ups use that device for five minutes. Try “resume it” or “turn it down a little” (three volume steps). Name a TV to switch targets, or use Clear memory. Xbox follow-ups control media, not gameplay.',
        ),
      );
    const settings = document.querySelector('.settings > div'),
      group = el('section', undefined, 'experience-group');
    group.append(el('h3', 'Voice feedback'));
    for (const [key, label] of [
      ['spoken', 'Speak command results'],
      ['tone', 'Play a short listening sound'],
    ]) {
      const wrap = el('label', undefined, 'inline-check'),
        input = el('input');
      input.type = 'checkbox';
      input.checked = prefs[key] === true;
      input.disabled = !(window.AudioContext || window.webkitAudioContext);
      input.onchange = () => {
        prefs[key] = input.checked;
        try {
          localStorage.setItem('cc-voice-feedback', JSON.stringify(prefs));
        } catch {}
        if (!input.checked && key === 'spoken') window.CC.stopSpeech();
      };
      wrap.append(input, document.createTextNode(label));
      group.append(wrap);
    }
    group.append(
      el(
        'p',
        'Replies play on this device. Microphone listening starts only when you tap Speak command.',
        'settings-hint',
      ),
    );
    settings.append(group);
    document.querySelector('#voice-target').addEventListener('change', () => {
      context.clear();
      updateContext();
    });
  });
})();
