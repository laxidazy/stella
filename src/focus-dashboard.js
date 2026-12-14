(() => {
  document.addEventListener('DOMContentLoaded', () => {
    const main = document.querySelector('main'),
      live = document.querySelector('#stella-live-trial'),
      talk = document.querySelector('#stella-talk-panel'),
      xbox = document.querySelector('#xbox-panel'),
      cards = document.querySelector('#cards'),
      music = document.querySelector('#stella-music');
    if (!main || !live || !talk || !xbox || !cards || !music) return;
    const el = (tag, text, cls) => {
      const node = document.createElement(tag);
      if (text !== undefined) node.textContent = text;
      if (cls) node.className = cls;
      return node;
    };
    const paths = {
      mic: 'M12 15a3 3 0 0 0 3-3V5a3 3 0 0 0-6 0v7a3 3 0 0 0 3 3Zm-7-3a7 7 0 0 0 14 0M12 19v3m-4 0h8',
      arrow: 'M12 19V5m-6 6 6-6 6 6',
      settings: 'M4 6h16M4 18h16M8 3v6m8 6v6M4 12h16m-4-3v6',
      game: 'M7 6h10a4 4 0 0 1 4 4l1 7a3 3 0 0 1-5 2l-3-3h-4l-3 3a3 3 0 0 1-5-2l1-7a4 4 0 0 1 4-4ZM7 9v6m-3-3h6m6-1h.01m3 3h.01',
      bookmark: 'M6 3h12v18l-6-4-6 4V3Z',
      moon: 'M20 14A8 8 0 0 1 10 4a8 8 0 1 0 10 10Z',
      tv: 'M3 5h18v14H3V5Zm6 17h6',
      music: 'M9 18V5l12-2v13M9 8l12-2M9 18a3 3 0 1 1-3-3h3m12 1a3 3 0 1 1-3-3h3',
      play: 'm8 5 11 7-11 7V5Z',
      pause: 'M8 5v14M16 5v14',
      previous: 'M5 5v14m14-14L8 12l11 7V5Z',
      next: 'M19 5v14M5 5l11 7-11 7V5Z',
      chevron: 'm9 5 7 7-7 7',
      refresh: 'M20 7v5h-5M4 17v-5h5m-4-4a8 8 0 0 1 14-3l1 2M4 17l1 2a8 8 0 0 0 14-3',
    };
    function icon(name) {
      const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      svg.setAttribute('viewBox', '0 0 24 24');
      svg.setAttribute('fill', 'none');
      svg.setAttribute('stroke', 'currentColor');
      svg.setAttribute('stroke-width', '1.6');
      svg.setAttribute('stroke-linecap', 'round');
      svg.setAttribute('stroke-linejoin', 'round');
      svg.setAttribute('aria-hidden', 'true');
      svg.classList.add('focus-icon');
      const path = document.createElementNS(svg.namespaceURI, 'path');
      path.setAttribute('d', paths[name] || paths.chevron);
      svg.append(path);
      return svg;
    }
    function button(text, name, fn, cls = '') {
      const b = el('button', undefined, cls);
      b.type = 'button';
      if (name) b.append(icon(name));
      b.append(el('span', text));
      b.onclick = fn;
      return b;
    }
    function disclosure(label, cls = '') {
      const d = el('details', undefined, cls);
      d.append(el('summary', label));
      return d;
    }
    const show = (node) => {
      if (!node) return;
      for (let n = node; n && n !== main; n = n.parentElement)
        if (n.tagName === 'DETAILS') n.open = true;
      node.scrollIntoView({
        block: 'start',
        behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth',
      });
    };
    function observe(
      node,
      render,
      options = { childList: true, subtree: true, characterData: true },
    ) {
      if (!node) return;
      render();
      new MutationObserver(render).observe(node, options);
    }
    function compactButton(b, name, label) {
      if (!b) return;
      b.setAttribute('aria-label', label);
      b.dataset.focusLabel = label;
      b.replaceChildren(icon(name));
      b.classList.add('focus-icon-button');
    }
    function proxy(source, label, name) {
      const b = button(label, name, () => source?.click(), 'focus-shortcut');
      if (!source) {
        b.disabled = true;
        return b;
      }
      observe(
        source,
        () => {
          b.disabled = source.disabled;
        },
        { attributes: true, attributeFilter: ['disabled'] },
      );
      return b;
    }
    document.body.classList.add('stella-focus');
    main.classList.add('focus-main');
    document.title = 'Stella · Command Center';
    const header = main.querySelector(':scope > header'),
      brand = header.firstElementChild;
    brand.classList.add('focus-brand');
    brand.prepend(el('span', 's', 'focus-mark'));
    brand.querySelector('h1').textContent = 'stella';
    brand.querySelector('.eyebrow').hidden = true;
    brand.querySelector('p').textContent = 'A little less effort.';
    const headerTools = el('div', undefined, 'focus-header-tools'),
      hostBadge = el('span', 'Checking host…', 'focus-host-badge'),
      settings = document.querySelector('.settings'),
      refresh = document.querySelector('#refresh');
    compactButton(refresh, 'refresh', 'Refresh device status');
    const settingsButton = button(
      'Settings',
      'settings',
      () => show(settings),
      'focus-header-settings',
    );
    settingsButton.setAttribute('aria-label', 'Open Stella settings');
    headerTools.append(hostBadge, refresh, settingsButton);
    header.append(headerTools);
    fetch('/api/runtime')
      .then((r) => {
        if (!r.ok) throw Error();
        return r.json();
      })
      .then((runtime) => {
        hostBadge.textContent = runtime.isPi ? 'Stella Pi' : 'This computer';
        hostBadge.dataset.connected = 'true';
      })
      .catch(() => {
        hostBadge.textContent = 'Host unavailable';
        hostBadge.dataset.connected = 'false';
      });
    // Pi-specific connection text and its native-speaker link remain available in settings.
    const moveHost = () => {
      const info = document.querySelector('#stella-pi-host');
      if (info && info.parentElement === header) {
        info.classList.add('focus-host-details');
        settings?.querySelector(':scope > div')?.prepend(info);
      }
    };
    new MutationObserver(moveHost).observe(header, { childList: true });
    moveHost();
    const originalLiveChildren = [...live.children],
      controls = originalLiveChildren.find((n) => n.classList.contains('row')),
      liveButtons = [...controls.querySelectorAll('button')],
      start = liveButtons.find((b) => b.textContent === 'Start live conversation'),
      end = liveButtons.find((b) => b.textContent === 'End live conversation'),
      mute = liveButtons.find((b) => /microphone/i.test(b.textContent)),
      stop = liveButtons.find((b) =>
        /^(?:Stop pending commands|Stop active tasks)$/.test(b.textContent),
      ),
      voiceTest = liveButtons.find((b) => b.textContent === 'Test voice response');
    if (!start || !end || !mute || !stop) return;
    const connectionInfo = originalLiveChildren.find((n) => n.classList.contains('settings-hint'));
    const originalHeading = live.querySelector(':scope > h2');
    originalHeading.textContent = 'Live with Stella';
    originalHeading.classList.add('focus-sr-only');
    const hero = el('div', undefined, 'focus-hero'),
      kicker = el('p', undefined, 'focus-kicker'),
      dot = el('span', undefined, 'focus-status-dot'),
      stateText = el('span', 'Ready when you are');
    kicker.append(dot, stateText);
    const question = el('h2', undefined, 'focus-question'),
      questionText = document.createTextNode('What’s the plan,'),
      name = el('span', 'friend?', 'focus-name');
    question.append(questionText, el('br'), name);
    const description = el(
      'p',
      'The next video. A good playlist. Or whatever’s on your mind.',
      'focus-description',
    );
    hero.append(kicker, question, description);
    const actions = el('div', undefined, 'focus-live-actions');
    start.textContent = 'Let’s talk';
    start.prepend(icon('mic'));
    start.setAttribute('aria-label', 'Start live conversation');
    start.classList.add('focus-live-start');
    end.textContent = 'End conversation';
    end.classList.add('focus-live-end');
    actions.append(start, end, mute, stop);
    const liveStatus = originalLiveChildren.find((n) =>
      n.classList.contains('stella-reply-status'),
    );
    liveStatus.classList.add('focus-live-status');
    const transcript = disclosure('Conversation', 'focus-transcript'),
      liveLog = live.querySelector('.stella-log'),
      copy =
        liveButtons.find((b) => b.textContent === 'Copy transcript') ||
        [...live.querySelectorAll('button')].find((b) => b.textContent === 'Copy transcript'),
      review = [...live.querySelectorAll('button')].find(
        (b) => b.textContent === 'Review saved conversations',
      );
    transcript.append(liveLog);
    const transcriptActions = copy?.parentElement;
    if (transcriptActions) transcript.append(transcriptActions);
    const saveStatus = originalLiveChildren.find(
      (n) => n.textContent === 'Conversation save status will appear here.',
    );
    if (saveStatus) transcript.append(saveStatus);
    const recent = button('Recent conversations', null, () => review?.click(), 'focus-recent');
    recent.append(icon('chevron'));
    const advanced = disclosure('Live settings, activity & privacy', 'focus-live-options');
    for (const child of originalLiveChildren)
      if (
        child !== originalHeading &&
        child !== controls &&
        child !== liveStatus &&
        child !== liveLog &&
        child !== transcriptActions &&
        child !== saveStatus
      )
        advanced.append(child);
    if (voiceTest) advanced.prepend(voiceTest);
    controls.remove();
    live.append(hero, actions, liveStatus, recent, transcript, advanced);
    const activity = document.querySelector('#stella-activity');
    let preferredName = 'friend';
    function updateHero() {
      const state = activity?.dataset.state || 'ready',
        label =
          activity?.querySelector('.stella-status-heading strong')?.textContent ||
          'Ready when you are',
        message = activity?.querySelector('[role=status] > p')?.textContent || '';
      live.dataset.focusState = state;
      stateText.textContent = label === 'Ready' ? 'Stella is ready' : label;
      questionText.textContent =
        {
          listening: 'I’m listening,',
          speaking: 'Here’s the thing,',
          working: 'Leave it with me,',
          thinking: 'One moment,',
          queued: 'It’s in the queue,',
          attention: 'Let’s take a look,',
          stopped: 'Ready when you are,',
        }[state] || 'What’s the plan,';
      name.textContent = preferredName + (['ready', 'finished'].includes(state) ? '?' : '.');
      description.textContent = ['ready', 'finished', 'stopped'].includes(state)
        ? 'The next video. A good playlist. Or whatever’s on your mind.'
        : message || 'Your request is in progress.';
      if (
        end.disabled &&
        start.disabled &&
        /set up|could not|unavailable|first|not configured/i.test(connectionInfo?.textContent || '')
      ) {
        stateText.textContent = 'Live conversation setup';
        description.textContent = connectionInfo.textContent;
      }
    }
    observe(activity, updateHero, {
      subtree: true,
      childList: true,
      characterData: true,
      attributes: true,
      attributeFilter: ['data-state'],
    });
    const updateControls = () => {
      const active = !end.disabled;
      start.hidden = active;
      end.hidden = !active;
      mute.hidden = !active;
      stop.hidden = stop.disabled;
      if (
        !active &&
        start.disabled &&
        connectionInfo &&
        /set up|could not|unavailable|first|not configured/i.test(connectionInfo.textContent)
      ) {
        stateText.textContent = 'Live conversation setup';
        description.textContent = connectionInfo.textContent;
        advanced.open = true;
      }
    };
    observe(start, updateControls, { attributes: true, attributeFilter: ['disabled'] });
    observe(connectionInfo, updateControls);
    observe(
      stop,
      () => {
        stop.hidden = stop.disabled;
      },
      { attributes: true, attributeFilter: ['disabled'] },
    );
    observe(liveLog, () => {
      if (liveLog.childElementCount) transcript.open = true;
    });
    const nameField = document.querySelector('#stella-everydayName');
    const updateName = () => {
      if (nameField?.value.trim()) preferredName = nameField.value.trim();
      updateHero();
    };
    nameField?.addEventListener('change', updateName);
    fetch('/api/stella/personality')
      .then((r) => r.json())
      .then((data) => {
        if (
          typeof data.personality?.everydayName === 'string' &&
          data.personality.everydayName.trim()
        )
          preferredName = data.personality.everydayName.trim();
        updateHero();
      })
      .catch(() => {});
    // The original form, microphone button, model picker and handlers are retained.
    const form = document.querySelector('#voice-form'),
      input = document.querySelector('#voice-text'),
      speak = document.querySelector('#speak'),
      send = form.querySelector('button'),
      targetLabel = talk.querySelector('.voice-target-inline'),
      talkOptions = disclosure('Voice options', 'focus-talk-options'),
      conversation = document.querySelector('#stella'),
      talkHistory = disclosure('Conversation & reply controls', 'focus-talk-history'),
      talkLog = conversation.querySelector('.stella-log');
    form.classList.add('focus-composer');
    form.querySelector('label').classList.add('focus-sr-only');
    input.placeholder = 'Ask Stella anything…';
    input.setAttribute('aria-label', 'Ask Stella or control a device');
    send.style.marginTop = '0';
    compactButton(send, 'arrow', 'Send to Stella');
    send.classList.add('focus-send');
    speak.type = 'button';
    speak.classList.add('focus-push-to-talk');
    speak.setAttribute('aria-label', 'Speak one question or command');
    form.insertBefore(speak, send);
    observe(
      speak,
      () => {
        speak.setAttribute(
          'aria-label',
          speak.getAttribute('aria-pressed') === 'true'
            ? 'Cancel listening'
            : 'Speak one question or command',
        );
      },
      { attributes: true, attributeFilter: ['aria-pressed'] },
    );
    if (targetLabel) talkOptions.append(targetLabel);
    const subcontrols = talk.querySelector('.voice-subcontrols');
    if (subcontrols) talkOptions.append(subcontrols);
    const heading = talk.querySelector(':scope > .heading');
    heading.querySelector('small').textContent = 'Type or push to talk';
    heading.classList.add('focus-talk-heading');
    for (const child of [...conversation.children]) if (child !== form) talkHistory.append(child);
    conversation.append(talkHistory);
    talk.insertBefore(form, conversation);
    const voiceState = document.querySelector('#voice-state');
    if (voiceState) {
      form.after(voiceState);
      observe(voiceState, () => {
        voiceState.dataset.focusIdle = String(voiceState.textContent === 'Ready to listen.');
      });
    }
    const contextRow = talk.querySelector('.context-row');
    if (contextRow) talkOptions.append(contextRow);
    talk.append(talkOptions);
    observe(talkLog, () => {
      if (talkLog.childElementCount) talkHistory.open = true;
    });
    const quick = document.querySelector('.quick-global'),
      shortcuts = el('section', undefined, 'focus-shortcuts');
    shortcuts.setAttribute('aria-label', 'Quick routines');
    const gaming = [...xbox.querySelectorAll('button')].find((b) =>
        b.textContent.includes('Start gaming'),
      ),
      night = [...quick.querySelectorAll('button')].find((b) =>
        b.textContent.startsWith('Night mode'),
      );
    shortcuts.append(
      proxy(gaming, 'Start gaming', 'game'),
      button(
        'Something to watch',
        'bookmark',
        () => show(document.querySelector('.library')),
        'focus-shortcut',
      ),
      proxy(night, 'Night mode', 'moon'),
    );
    const xboxPower = xbox.querySelector('.remote-controls > .row');
    if (xboxPower) {
      xboxPower.classList.add('focus-xbox-power');
      xbox.querySelector(':scope > p')?.after(xboxPower);
    }
    const room = el('div', undefined, 'focus-room');
    room.setAttribute('aria-label', 'Your devices');
    function device(source, label, kind, statusNode) {
      const wrap = disclosure('', 'focus-device'),
        summary = wrap.querySelector('summary');
      summary.replaceChildren();
      const identity = el('div', undefined, 'focus-device-identity'),
        title = el('strong', label),
        subtitle = el(
          'span',
          kind === 'game' ? 'Bottom TV · HDMI 1' : 'Checking device…',
          'focus-device-source',
        ),
        badge = el('span', 'Checking', 'focus-device-status');
      identity.append(title, subtitle);
      summary.append(icon(kind), identity, badge, icon('chevron'));
      wrap.append(source);
      observe(statusNode, () => {
        badge.textContent = statusNode.textContent;
        badge.classList.toggle('online', statusNode.classList.contains('online'));
      });
      return { wrap, subtitle };
    }
    const xboxDevice = device(xbox, 'Xbox', 'game', xbox.querySelector('.status')),
      topDevice = device(
        document.querySelector('#status-top').closest('section'),
        'Top TV',
        'tv',
        document.querySelector('#status-top'),
      ),
      bottomDevice = device(
        document.querySelector('#status-bottom').closest('section'),
        'Bottom TV',
        'tv',
        document.querySelector('#status-bottom'),
      );
    cards.replaceChildren(topDevice.wrap, bottomDevice.wrap);
    room.append(xboxDevice.wrap, cards);
    const xboxTitle = xbox.querySelector('.xbox-now');
    observe(xboxTitle, () => {
      const text = xboxTitle.querySelector('strong')?.textContent;
      xboxDevice.subtitle.textContent =
        text && text !== 'Your gaming setup' ? text + ' · HDMI 1' : 'Bottom TV · HDMI 1';
    });
    window.addEventListener('cc:live', (e) => {
      for (const [tv, target] of [
        ['top', topDevice],
        ['bottom', bottomDevice],
      ]) {
        const state = e.detail?.[tv];
        if (!state) continue;
        target.subtitle.textContent =
          state.connection !== 'device'
            ? 'Control connection unavailable'
            : [
                state.app || state.input || 'Connected',
                state.playback && state.playback !== 'unknown' ? state.playback : '',
              ]
                .filter(Boolean)
                .join(' · ');
      }
    });
    // A small now-playing strip; search, queue, timers and setup remain one level down.
    music.classList.add('focus-music');
    const musicChildren = [...music.children],
      musicHeading = music.querySelector(':scope > .heading'),
      nowPlaying = music.querySelector('.music-now-playing'),
      connection = music.querySelector('.music-connection'),
      musicRow = musicChildren.find((n) => n.classList.contains('row')),
      musicButtons = [...musicRow.querySelectorAll('button')],
      transport = el('div', undefined, 'focus-music-transport'),
      musicInfo = el('div', undefined, 'focus-music-info'),
      musicBadge = el('span', 'Checking music…', 'focus-music-badge'),
      musicOptions = disclosure('Music controls, search & queue', 'focus-music-options');
    const findMusic = (text) => musicButtons.find((b) => b.textContent === text),
      resume = findMusic('Resume'),
      pause = findMusic('Pause');
    for (const [text, symbol] of [
      ['Previous', 'previous'],
      ['Resume', 'play'],
      ['Pause', 'pause'],
      ['Next', 'next'],
    ]) {
      const b = findMusic(text);
      compactButton(b, symbol, text === 'Resume' ? 'Resume music' : text + ' music');
      transport.append(b);
    }
    for (const b of [...musicRow.children]) musicOptions.append(b);
    const checkMusic = musicHeading.querySelector('button');
    if (checkMusic) musicOptions.append(checkMusic);
    musicHeading.querySelector('h2').textContent = 'Apple Music';
    musicInfo.append(musicHeading, nowPlaying, musicBadge);
    const strip = el('div', undefined, 'focus-music-strip'),
      art = el('span', undefined, 'focus-music-art');
    art.append(icon('music'));
    strip.append(art, musicInfo, transport);
    for (const child of musicChildren)
      if (child !== musicHeading && child !== nowPlaying && child !== musicRow)
        musicOptions.append(child);
    musicRow.remove();
    music.append(strip, musicOptions);
    observe(nowPlaying, () => {
      const playing = /^Playing[:\s]/.test(nowPlaying.textContent);
      resume.hidden = playing;
      pause.hidden = !playing;
    });
    observe(
      connection,
      () => {
        const ready = connection.dataset.state === 'connected';
        musicBadge.textContent = ready ? 'Stella speaker output' : connection.textContent;
        musicBadge.dataset.connected = String(ready);
      },
      {
        childList: true,
        characterData: true,
        subtree: true,
        attributes: true,
        attributeFilter: ['data-state'],
      },
    );
    const choices = music.querySelector('.music-choices');
    observe(choices, () => {
      if (choices.childElementCount) musicOptions.open = true;
    });
    const more = disclosure('Routines, timers & more', 'focus-more');
    if (quick) more.append(quick);
    const management = document.querySelector('.management'),
      library = document.querySelector('.library');
    if (management) more.append(management);
    if (library) more.append(library);
    const notice = document.querySelector('#notice'),
      feedback = document.querySelector('.command-feedback'),
      footer = main.querySelector('footer');
    header.after(live, talk, shortcuts, room, music);
    if (feedback) music.after(feedback);
    music.after(notice);
    notice.after(more);
    if (settings) more.after(settings);
    if (footer) main.append(footer);
    document.body.dataset.focusReady = 'true';
    window.StellaFocus = {
      version: 1,
      openSettings: () => show(settings),
      openSaved: () => show(library),
    };
  });
})();
