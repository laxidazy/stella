(() => {
  const el = (tag, text, cls) => {
    const e = document.createElement(tag);
    if (text !== undefined) e.textContent = text;
    if (cls) e.className = cls;
    return e;
  };
  let settings = {
    answers: true,
    voice: 'af_heart',
    rate: 1,
    volume: 1,
    web: true,
    weatherLocation: '',
  };
  try {
    settings = { ...settings, ...JSON.parse(localStorage.getItem('stella-settings') || '{}') };
  } catch {}
  if (
    !['af_heart', 'af_bella', 'af_sarah', 'bf_emma', 'bf_isabella', 'am_michael'].includes(
      settings.voice,
    )
  )
    settings.voice = 'af_heart';
  let personality = {};
  const save = () => {
    try {
      localStorage.setItem('stella-settings', JSON.stringify(settings));
    } catch {}
  };
  const newId = () =>
    crypto.randomUUID
      ? crypto.randomUUID()
      : Array.from(crypto.getRandomValues(new Uint8Array(20)), (n) =>
          n.toString(16).padStart(2, '0'),
        ).join('');
  const sessionId = newId(); // A fresh, private, in-memory conversation for each page/tab.
  const controllers = new Set();
  let controller = null,
    pending = false,
    lastKind = '',
    generation = 0,
    lastReply = '',
    log,
    replyStatus,
    stopButton,
    sendButton,
    voiceFeedback,
    draft = null,
    lastSpeechState = 'stopped';
  const speech = window.createStellaSpeech({
    getSettings: () => settings,
    visible: () => !document.hidden,
    onState: (state) => {
      window.StellaMusicFocus?.('reply', ['preparing', 'speaking'].includes(state));
      lastSpeechState = state;
      window.StellaActivity?.speech(state);
      if (!replyStatus) return;
      if (state === 'preparing') replyStatus.textContent = 'Stella is preparing her voice…';
      else if (state === 'speaking') replyStatus.textContent = 'Stella is speaking…';
      else if (state === 'finished' || state === 'stopped')
        replyStatus.textContent = pending ? 'Stella is thinking…' : '';
      else replyStatus.textContent = state;
      if (voiceFeedback)
        voiceFeedback.textContent =
          state === 'finished'
            ? 'Voice preview or reply finished.'
            : state === 'stopped'
              ? 'Audio stopped.'
              : replyStatus.textContent;
      updateStop();
    },
  });
  window.StellaSpeech = speech;
  let voiceWarmed = false;
  function prepareVoice(force = false) {
    speech.unlock();
    if (force || !voiceWarmed) {
      voiceWarmed = true;
      fetch('/api/stella/speech/warm', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{}',
      }).catch(() => {});
    }
  }
  document.addEventListener('pointerdown', () => prepareVoice(), { passive: true });
  document.addEventListener('keydown', () => prepareVoice(), { passive: true });
  function updateStop() {
    if (stopButton) stopButton.disabled = !pending && !speech.isSpeaking();
    if (sendButton) sendButton.disabled = false;
  }
  function row(role, text, sources = []) {
    if (!log) return;
    const article = el('article', undefined, 'stella-message stella-' + role.toLowerCase());
    article.append(el('strong', role));
    const content = el('p');
    // Cite retrieved material inline using the API's verified annotation spans.
    let at = 0;
    const spans = sources
      .filter(
        (s) =>
          Number.isInteger(s.start) &&
          Number.isInteger(s.end) &&
          s.start >= 0 &&
          s.end > s.start &&
          s.end <= text.length,
      )
      .sort((a, b) => a.start - b.start);
    for (const s of spans) {
      if (s.start < at) continue;
      content.append(document.createTextNode(text.slice(at, s.start)));
      const a = link(s, ' [' + (sources.indexOf(s) + 1) + '] ');
      if (a) content.append(a);
      at = s.end;
    }
    content.append(document.createTextNode(text.slice(at).replace(/\uE200[^\uE201]*\uE201/g, '')));
    article.append(content);
    if (sources.length) {
      const refs = el('div', undefined, 'stella-sources');
      const seen = new Set();
      for (const s of sources) {
        if (seen.has(s.url)) continue;
        seen.add(s.url);
        const a = link(s, s.title);
        if (a) refs.append(a);
      }
      article.append(refs);
    }
    log.append(article);
    while (log.children.length > 14) log.firstElementChild.remove();
    log.scrollTop = log.scrollHeight;
    return { article, content };
  }
  function link(source, title) {
    let url;
    try {
      url = new URL(source.url);
      if (!['https:', 'http:'].includes(url.protocol)) return null;
    } catch {
      return null;
    }
    const a = el('a', title);
    a.href = url.href;
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
    return a;
  }
  function discardDraft(label) {
    if (!draft) return;
    if (label) {
      draft.article.setAttribute('aria-busy', 'false');
      draft.article.append(el('small', label));
    } else draft.article.remove();
    draft = null;
  }
  function begin(text) {
    window.StellaActivity?.set('regular', { state: 'thinking', label: text });
    if (window.StellaLive?.isActive())
      window.StellaLive.end('Switched to the regular Stella conversation.');
    speech.stop();
    discardDraft('Reply interrupted.');
    row('You', text);
    pending = true;
    replyStatus.textContent = 'Stella is thinking…';
    updateStop();
  }
  function finish(data, { speak = true, remaining = controllers.size } = {}) {
    window.StellaActivity?.result('regular', data);
    window.dispatchEvent(new Event('stella:result'));
    if (data.kind === 'command') {
      if ('followupTarget' in data) {
        window.CC.context.clear();
        window.CC.context.seed(data.followupTarget);
      } else if (data.music) window.CC.context.remember({}, data);
      window.CC.updateContext();
    }
    if (data.music) window.dispatchEvent(new CustomEvent('music:result', { detail: data }));
    lastKind = data.kind || 'command';
    lastReply = data.reply || window.CC.summary(data);
    discardDraft();
    row('Stella', lastReply, data.sources || []);
    pending = remaining > 0;
    if (!speech.isSpeaking() && ['stopped', 'finished'].includes(lastSpeechState))
      replyStatus.textContent = data.live
        ? 'Checked live sources just now.'
        : data.liveUnavailable
          ? 'Live information could not be verified.'
          : '';
    updateStop();
    if (speak) {
      if (data.kind === 'command') window.CC.speak?.(lastReply);
      else speech.speak(lastReply, { enabled: settings.answers });
    }
  }
  function fail(message) {
    window.StellaActivity?.set('regular', { state: 'attention', label: message });
    speech.stop();
    if (pending) {
      pending = false;
      lastKind = '';
      discardDraft('Reply interrupted; this is only a partial answer.');
      row('Stella', message);
      replyStatus.textContent = message;
      updateStop();
    }
  }
  async function post(path, body, signal) {
    const r = await fetch('/api/stella/' + path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(path === 'personality' ? body : { sessionId, ...body }),
      signal,
    });
    const d = await r.json();
    if (!r.ok) throw Error(d.error || 'Stella could not complete that request.');
    return d;
  }
  async function stop({ clear = false } = {}) {
    window.StellaActivity?.set('regular', { state: 'stopped', label: 'Reply stopped.' });
    if (window.StellaLive?.isActive()) window.StellaLive.end();
    generation++;
    for (const c of controllers) c.abort();
    controllers.clear();
    controller = null;
    speech.stop();
    discardDraft(clear ? null : 'Reply stopped; this is only a partial answer.');
    const wasPending = pending;
    pending = false;
    updateStop();
    if (clear) {
      lastKind = '';
      lastReply = '';
      log.replaceChildren();
      document.querySelector('#voice-text').value = '';
      document.querySelector('#voice-state').textContent = 'Ready to listen.';
      window.CC.context.clear();
      window.CC.updateContext();
    }
    replyStatus.textContent = clear
      ? 'Starting a new conversation…'
      : wasPending
        ? 'Stopping reply. Device requests already sent remain in effect.'
        : '';
    try {
      const d = await post(clear ? 'clear' : 'cancel', {});
      replyStatus.textContent = d.message;
    } catch (e) {
      replyStatus.textContent =
        'Audio stopped, but the server could not confirm cancellation. ' + e.message;
    }
  }
  async function request(text) {
    const local = text
      .toLowerCase()
      .replace(/^(?:hey\s+)?stella\b[,!:.?\s]*/, '')
      .replace(/[.!?]/g, '')
      .trim();
    if (/^(?:stop talking|stop speaking|be quiet|stop reply|silence)$/.test(local)) {
      await stop();
      return { canceled: true, reply: 'Reply stopped.' };
    }
    if (
      /^(?:forget (?:this|our) conversation|clear (?:our |this )?(?:conversation|memory)|new conversation)$/.test(
        local,
      )
    ) {
      await stop({ clear: true });
      return { canceled: true, reply: 'Conversation cleared.' };
    }
    let model = document.querySelector('#chat-model')?.value;
    if (
      !window.CC.context.followup(text) &&
      !window.StellaMusicCommands?.parseMusicRequest(text) &&
      !document.querySelector('#ai-enabled').checked &&
      !/^(?:please )?(?:remember |forget |what (?:do you|have you) remember|show (?:my |your )?(?:saved |long[ -]term )?memor|list (?:my |your )?memor)/i.test(
        local,
      ) &&
      !/^(?:(?:hey )?stella[,!:.?\s]*)?(?:what(?: is|’s|'s) your name|who are you|hello|hi|hey)?[?!.]*$/i.test(
        text,
      )
    )
      throw Error('Enable Use ChatGPT in Voice examples & options to ask Stella questions.');
    const version = generation;
    controller = new AbortController();
    const requestController = controller;
    controllers.add(requestController);
    prepareVoice(true);
    let requestDraft = null,
      replyStream = null,
      streamText = '';
    try {
      const localOnly =
        !!window.CC.context.followup(text) ||
        !!window.StellaMusicCommands?.parseMusicRequest(text) ||
        /^(?:please )?(?:remember |forget |what (?:do you|have you) remember|show (?:my |your )?(?:saved |long[ -]term )?memor|list (?:my |your )?memor)/i.test(
          local,
        ) ||
        /^(?:hi|hello|hey|good morning|good afternoon|good evening|whats your name|what is your name|who are you|what are you called|do you know your name|what is my name|whats my name)?$/.test(
          local,
        );
      if (!model && !localOnly && window.CCAuth?.ready) {
        await window.CCAuth.ready;
        if (version !== generation || requestController.signal.aborted)
          return { canceled: true, reply: 'Reply stopped.' };
        model = document.querySelector('#chat-model')?.value;
      }
      const response = await fetch('/api/stella/chat/stream', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sessionId,
          text,
          model,
          defaultTv:
            window.CC.context.current()?.tv || document.querySelector('#voice-target').value,
          deviceContext: window.CC.context.current(),
          weatherLocation: settings.weatherLocation,
          webEnabled: settings.web,
          timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        }),
        signal: requestController.signal,
      });
      if (!response.ok) {
        const d = await response.json();
        throw Error(d.error || 'Stella could not answer.');
      }
      const data = await window.StellaStream.readChatStream(response.body, {
        onText: (delta) => {
          if (version !== generation) return;
          streamText += delta;
          if (!requestDraft) {
            requestDraft = row('Stella', '');
            requestDraft.article.setAttribute('aria-busy', 'true');
            if (controllers.size === 1)
              replyStream = speech.beginStream({ enabled: settings.answers });
          }
          requestDraft.content.textContent = streamText;
          log.scrollTop = log.scrollHeight;
          replyStream?.append(delta);
          updateStop();
        },
      });
      if (version !== generation) return { canceled: true, reply: 'Reply stopped.' };
      if (streamText && data.reply !== streamText)
        throw Error('Stella’s reply changed while streaming. Please ask again.');
      replyStream?.end();
      if (data.kind === 'command' && !data.music) {
        window.CC.render(data, {}, '/api/stella/chat', { silent: true });
        window.dispatchEvent(new Event('cc:refresh'));
      }
      requestDraft?.article.remove();
      finish(data, {
        speak: !streamText || data.kind === 'command',
        remaining: controllers.size - 1,
      });
      if (data.memoryChanged) window.dispatchEvent(new Event('stella:memory'));
      return data;
    } catch (e) {
      if (version !== generation || e.name === 'AbortError')
        return {
          canceled: true,
          reply: 'Reply stopped. Device requests already sent remain in effect.',
        };
      speech.stop();
      discardDraft('Reply interrupted; this is only a partial answer.');
      throw e;
    } finally {
      controllers.delete(requestController);
      if (version === generation) {
        if (controller === requestController) controller = null;
        pending = controllers.size > 0;
        updateStop();
      }
    }
  }
  function shouldHandle(text) {
    try {
      if (window.CC.context.followup(text)?.device === 'music') return true;
    } catch (e) {
      if (e.clarification) return true;
    }
    if (
      window.StellaMusicCommands?.parseMusicRequest(text) ||
      (window.CCMusic?.hasChoices() &&
        /^(?:play |choose |pick )?(?:number |option )?\d{1,2}[.!?]*$/i.test(text.trim()))
    )
      return true;
    const s = text.replace(/^(?:hey\s+)?stella\b[,!:.?\s]*/i, '').trim();
    return (
      /^(?:what|why|how|who|when|where|which|is|are|does|do|did|will|would|should|explain|tell me|calculate|search|look up|find out|hi\b|hello\b|hey\b|thanks\b|thank you\b|stop talking|stop speaking|be quiet|stop reply|silence|forget|clear (?:our |this )?(?:conversation|memory)|new conversation)\b/i.test(
        s,
      ) ||
      !s ||
      (lastKind === 'answer' &&
        /^(?:and |also |that |it |the other|more|go on|yes\b|no\b)/i.test(s))
    );
  }
  window.Stella = {
    getInformationSettings: () => ({
      webEnabled: settings.web === true,
      weatherLocation: settings.weatherLocation || '',
    }),
    sessionId,
    begin,
    request,
    shouldHandle,
    fail,
    stop,
    commandReply: (data) => window.stellaCommandReply(data, personality),
    completeLocal(data, request, reply) {
      if (pending && request?.stellaSession === sessionId)
        finish(
          { kind: 'command', reply: reply || window.CC.summary(data), ...data },
          { speak: false },
        );
    },
    get active() {
      return pending;
    },
  };
  document.addEventListener('DOMContentLoaded', () => {
    const voice = document.querySelector('#speak').closest('section');
    voice.querySelector('h2').textContent = 'Talk to Stella';
    voice.querySelector('.heading small').textContent = 'Tap to speak a question or command';
    const panel = el('section', undefined, 'card stella-panel');
    panel.id = 'stella';
    const heading = el('div', undefined, 'heading');
    heading.append(el('h2', 'Stella'));
    panel.append(
      heading,
      el(
        'p',
        'Your home assistant. Ask a question, control a device, or continue the conversation.',
      ),
    );
    log = el('div', undefined, 'stella-log');
    log.setAttribute('role', 'log');
    log.setAttribute('aria-label', 'Conversation with Stella');
    log.setAttribute('aria-live', 'polite');
    panel.append(log);
    const form = document.querySelector('#voice-form'),
      oldDetails = form.parentElement;
    panel.append(form);
    oldDetails.remove();
    form.querySelector('label').textContent = 'Ask Stella or control a device';
    const input = form.querySelector('#voice-text');
    input.maxLength = 1500;
    input.placeholder = 'Stella, why is the sky blue?';
    input.autocomplete = 'off';
    sendButton = form.querySelector('button');
    sendButton.textContent = 'Send to Stella';
    const controls = el('div', undefined, 'row');
    stopButton = el('button', 'Stop reply');
    stopButton.type = 'button';
    stopButton.onclick = () => stop();
    const clear = el('button', 'New conversation');
    clear.type = 'button';
    clear.onclick = () => stop({ clear: true });
    const repeat = el('button', 'Read last reply');
    repeat.type = 'button';
    repeat.onclick = () => speech.speak(lastReply || "I'm Stella. What can I help you with?");
    controls.append(stopButton, repeat, clear);
    panel.append(controls);
    replyStatus = el('p', undefined, 'stella-reply-status');
    replyStatus.setAttribute('role', 'status');
    panel.append(
      replyStatus,
      el(
        'small',
        'Recent conversation expires after 30 minutes or a restart. Explicitly saved memories persist until you delete them. Each page has its own conversation. Questions and recent context go to your selected ChatGPT model; live lookups use web search or Open-Meteo weather data.',
      ),
    );
    voice.after(panel);
    updateStop();
    const group = el('section', undefined, 'experience-group');
    group.id = 'stella-settings';
    group.append(el('h3', 'Stella · voice & information'));
    const check = (key, label) => {
      const wrap = el('label', undefined, 'inline-check'),
        box = el('input');
      box.type = 'checkbox';
      box.checked = !!settings[key];
      box.onchange = () => {
        settings[key] = box.checked;
        save();
        if (key === 'answers' && !box.checked) speech.stop();
        if (key === 'web' && window.StellaLive?.isActive())
          window.StellaLive.end(
            'Live information settings changed. Start a fresh conversation when ready.',
          );
      };
      wrap.append(box, document.createTextNode(label));
      group.append(wrap);
      return box;
    };
    const answerToggle = check('answers', 'Speak Stella’s answers');
    answerToggle.disabled = !(window.AudioContext || window.webkitAudioContext);
    check('web', 'Allow live web lookups');
    const voiceLabel = el('label', 'Voice'),
      select = el('select');
    select.id = 'stella-voice';
    voiceLabel.htmlFor = select.id;
    voiceLabel.append(select);
    group.append(voiceLabel);
    select.replaceChildren(
      ...[
        ['af_heart', 'Heart · American English'],
        ['af_bella', 'Bella · American English'],
        ['af_sarah', 'Sarah · American English'],
        ['bf_emma', 'Emma · British English'],
        ['bf_isabella', 'Isabella · British English'],
        ['am_michael', 'Michael · American English'],
      ].map(([id, name]) => new Option(name, id)),
    );
    select.value = settings.voice;
    select.onchange = () => {
      speech.stop();
      settings.voice = select.value;
      save();
    };
    for (const [key, label, min, max, step] of [
      ['rate', 'Speaking speed', 0.7, 1.4, 0.05],
      ['volume', 'Reply volume', 0, 1, 0.05],
    ]) {
      const wrap = el('label', label),
        range = el('input'),
        out = el(
          'output',
          key === 'rate'
            ? Number(settings[key]).toFixed(2) + '×'
            : Math.round(settings[key] * 100) + '%',
        );
      range.type = 'range';
      range.min = min;
      range.max = max;
      range.step = step;
      range.value = settings[key];
      range.setAttribute('aria-label', label);
      range.oninput = () => {
        settings[key] = Number(range.value);
        out.textContent =
          key === 'rate' ? settings[key].toFixed(2) + '×' : Math.round(settings[key] * 100) + '%';
        save();
      };
      wrap.append(out, range);
      group.append(wrap);
    }
    const preview = el('button', 'Preview voice');
    preview.type = 'button';
    preview.onclick = () =>
      speech.speak(
        "Hi, I'm Stella. Ready when you are. Questions, TV, Xbox... I've got a few talents. What can I help you with?",
      );
    const stopPreview = el('button', 'Stop voice');
    stopPreview.type = 'button';
    stopPreview.onclick = () => speech.stop();
    const previewControls = el('div', undefined, 'row');
    previewControls.append(preview, stopPreview);
    voiceFeedback = el('p', undefined, 'settings-hint');
    voiceFeedback.setAttribute('role', 'status');
    group.append(previewControls, voiceFeedback);
    const voiceStatus = el('p', 'Checking local neural voice…', 'settings-hint');
    group.append(voiceStatus);
    fetch('/api/stella/speech')
      .then((r) => {
        if (!r.ok) throw Error();
        return r.json();
      })
      .then((d) => {
        voiceStatus.textContent = d.installed
          ? 'Kokoro neural voice · generated on your host · no voice usage fees. The first reply loads the model.'
          : 'Local voice needs setup on this host. See STELLA-VOICE.md.';
      })
      .catch(() => (voiceStatus.textContent = 'Could not check local voice. Try Preview voice.'));
    const placeLabel = el('label', 'Weather city (optional)'),
      place = el('input');
    place.type = 'text';
    place.maxLength = 120;
    place.value = settings.weatherLocation;
    place.placeholder = 'City, state or country';
    place.setAttribute('aria-label', 'Weather city');
    place.onchange = () => {
      settings.weatherLocation = place.value.trim();
      save();
    };
    placeLabel.append(place);
    group.append(
      placeLabel,
      el(
        'p',
        'Without a saved city, Stella will ask where you want the weather. Neural voices play on the device using this page. Wake-word listening will be added on the Pi; for now, tap the microphone.',
        'settings-hint',
      ),
    );
    document.querySelector('.settings > div').append(group);
    const profile = el('section', undefined, 'experience-group stella-personality');
    profile.id = 'stella-personality';
    profile.append(
      el('h3', 'Stella · personality'),
      el(
        'p',
        'Warm, composed, slightly witty, and concise. A little humor when it fits. Names follow the mood of the conversation.',
        'settings-hint',
      ),
    );
    const profileForm = el('form'),
      fields = {};
    profile.append(profileForm);
    for (const [key, title] of [
      ['everydayName', 'Everyday name'],
      ['casualName', 'Casual name'],
      ['occasionalTitle', 'Occasional title'],
    ]) {
      const label = el('label', title),
        field = el('input');
      field.type = 'text';
      field.id = 'stella-' + key;
      field.maxLength = 40;
      field.disabled = true;
      label.htmlFor = field.id;
      label.append(field);
      profileForm.append(label);
      fields[key] = field;
    }
    for (const [key, title, choices] of [
      [
        'tone',
        'Tone',
        [
          ['warm_composed', 'Warm & composed'],
          ['straightforward', 'Straightforward & calm'],
        ],
      ],
      [
        'humor',
        'Humor',
        [
          ['occasional', 'Light wit & occasional jokes'],
          ['off', 'No jokes'],
        ],
      ],
      [
        'language',
        'Language',
        [
          ['casual', 'Casual'],
          ['formal', 'Formal'],
        ],
      ],
      [
        'length',
        'Answer length',
        [
          ['concise', 'Concise'],
          ['balanced', 'Balanced detail'],
        ],
      ],
      [
        'suggestions',
        'Suggestions',
        [
          ['occasional', 'Occasional relevant suggestions'],
          ['on_request', 'Wait for my requests'],
        ],
      ],
    ]) {
      const label = el('label', title),
        field = el('select');
      field.id = 'stella-' + key;
      field.disabled = true;
      field.replaceChildren(...choices.map(([value, text]) => new Option(text, value)));
      label.htmlFor = field.id;
      label.append(field);
      profileForm.append(label);
      fields[key] = field;
    }
    const ackLabel = el('label', undefined, 'inline-check'),
      ack = el('input');
    ack.type = 'checkbox';
    ack.disabled = true;
    ackLabel.append(ack, document.createTextNode('Short, friendly command acknowledgements'));
    profileForm.append(ackLabel);
    fields.shortAcknowledgements = ack;
    const saveProfile = el('button', 'Save personality');
    saveProfile.disabled = true;
    saveProfile.type = 'submit';
    profileForm.append(saveProfile);
    const profileStatus = el('p', 'Loading personality…', 'settings-hint');
    profileStatus.setAttribute('role', 'status');
    profile.append(
      profileStatus,
      el(
        'p',
        'Suggestions appear only in replies and never trigger extra actions. These preferences are saved on the host and shared across paired devices; New conversation keeps them.',
        'settings-hint',
      ),
    );
    document.querySelector('.settings > div').append(profile);
    const fillProfile = (p) => {
      personality = p;
      for (const [key, field] of Object.entries(fields)) {
        if (key === 'shortAcknowledgements') field.checked = p[key];
        else field.value = p[key];
        field.disabled = false;
      }
      saveProfile.disabled = false;
    };
    profileForm.onsubmit = async (e) => {
      e.preventDefault();
      saveProfile.disabled = true;
      profileStatus.textContent = 'Saving personality…';
      try {
        const value = Object.fromEntries(
          Object.entries(fields).map(([key, field]) => [
            key,
            key === 'shortAcknowledgements' ? field.checked : field.value,
          ]),
        );
        const d = await post('personality', value);
        fillProfile(d.personality);
        profileStatus.textContent = d.message;
      } catch (e) {
        profileStatus.textContent = e.message;
      } finally {
        saveProfile.disabled = false;
      }
    };
    fetch('/api/stella/personality')
      .then(async (r) => {
        const d = await r.json();
        if (!r.ok) throw Error(d.error || 'Could not load personality.');
        fillProfile(d.personality);
        profileStatus.textContent = 'Saved preferences apply to Stella’s next reply.';
      })
      .catch((e) => (profileStatus.textContent = e.message));
    const clearMemory = [...document.querySelectorAll('.context-row button')].find(
      (b) => b.textContent === 'Clear memory',
    );
    if (clearMemory) {
      clearMemory.textContent = 'Clear conversation';
      clearMemory.onclick = () => stop({ clear: true });
    }
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) speech.stop();
    });
    window.addEventListener('pagehide', () => {
      for (const c of controllers) c.abort();
      speech.stop();
      fetch('/api/stella/clear', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionId }),
        keepalive: true,
      }).catch(() => {});
    });
  });
})();
