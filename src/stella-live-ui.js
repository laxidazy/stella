(() => {
  document.addEventListener('DOMContentLoaded', () => {
    const el = (tag, text, cls) => {
      const e = document.createElement(tag);
      if (text !== undefined) e.textContent = text;
      if (cls) e.className = cls;
      return e;
    };
    const local =
      ['localhost'].includes(location.hostname) &&
      location.port === '8765' &&
      location.protocol === 'http:';
    const panel = el('section', undefined, 'card stella-panel');
    panel.id = 'stella-live-trial';
    panel.append(
      el('h2', 'Stella · live conversation trial'),
      el(
        'p',
        'Talk naturally with Gemini Live: control your TVs and Xbox, ask a general question, or check current weather and live web information. Try “power on the command center,” “search YouTube for Example Creator on the bottom TV,” or starting gaming. Search and channel requests show results; ask to play a video when you want playback. If Stella asks a question, a short reply such as “both TVs,” “the bottom one,” or “HDMI 1” completes the pending request. Ask her to explain a saved routine or how Command Center works. She gives a varied short acknowledgement before a task and reports its result afterward. Device actions use the existing command checks.',
      ),
    );
    const connection = el('p', 'Checking trial setup…', 'settings-hint'),
      controls = el('div', undefined, 'row'),
      start = el('button', 'Start live conversation'),
      test = el('button', 'Test voice response'),
      end = el('button', 'End live conversation'),
      mute = el('button', 'Mute microphone'),
      stopCommands = el('button', 'Stop active tasks');
    for (const b of [start, test, end, mute, stopCommands]) {
      b.type = 'button';
      b.disabled = true;
    }
    controls.append(start, test, mute, stopCommands, end);
    const plannerHint = el('p', undefined, 'settings-hint');
    function updatePlannerHint() {
      const option = document.querySelector('#chat-model')?.selectedOptions?.[0];
      plannerHint.textContent = option?.value
        ? 'Flexible commands and web lookups: ' + option.textContent
        : 'Select a ChatGPT model for flexible commands and web lookups.';
    }
    panel.append(connection, plannerHint, controls);
    window.addEventListener('cc:modelchange', updatePlannerHint);
    document.querySelector('#chat-model')?.addEventListener('change', updatePlannerHint);
    window.CCAuth?.ready?.then(updatePlannerHint);
    updatePlannerHint();
    const status = el('p', 'Microphone off.', 'stella-reply-status');
    status.setAttribute('role', 'status');
    const timings = el('p', undefined, 'settings-hint'),
      log = el('div', undefined, 'stella-log');
    log.setAttribute('role', 'log');
    log.setAttribute('aria-label', 'Live conversation trial');
    panel.append(
      status,
      timings,
      log,
      el(
        'small',
        'Audio and live transcripts are sent to Google while connected. Weather lookups use Open-Meteo; web questions use your connected ChatGPT account and selected model when Allow live web lookups is on. Google’s free-tier content may be used for product improvement. The microphone turns off when you end the trial or leave this page. Trials stop after five minutes or one minute of inactivity.',
      ),
    );
    const saveStatus = el('p', 'Conversation save status will appear here.', 'settings-hint'),
      transcriptActions = el('div', undefined, 'row'),
      copyTranscript = el('button', 'Copy transcript'),
      reviewTranscript = el('button', 'Review saved conversations');
    saveStatus.setAttribute('role', 'status');
    copyTranscript.type = reviewTranscript.type = 'button';
    transcriptActions.append(copyTranscript, reviewTranscript);
    log.after(transcriptActions, saveStatus);
    copyTranscript.onclick = async () => {
      try {
        await navigator.clipboard.writeText(log.innerText);
        saveStatus.textContent = 'Transcript copied.';
      } catch {
        saveStatus.textContent = 'Copy failed. Select the transcript text and copy it manually.';
      }
    };
    reviewTranscript.onclick = () => {
      memoryPanel.open = true;
      memoryReview.open = true;
      loadMemory();
      memoryPanel.scrollIntoView({ block: 'nearest' });
    };
    document.querySelector('#stella').after(panel);
    let configured = false,
      active = false,
      rows = {},
      latestResponse,
      localPending = 0,
      queuePending = 0;
    async function post(route, body) {
      const r = await fetch('/api/stella/live/' + route, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        }),
        d = await r.json();
      if (!r.ok) throw Error(d.error || 'Trial setup failed.');
      return d;
    }
    const clock = (at) =>
      new Date(at || Date.now()).toLocaleTimeString([], {
        hour: 'numeric',
        minute: '2-digit',
        second: '2-digit',
      });
    const tidy = (text) =>
      String(text || '')
        .replace(/([.!?])(?=[A-Z][a-z]|\bI['’])/g, '$1 ')
        .trim();
    const live = window.createStellaLive({
      onPending: (count) => {
        localPending = count;
        updateQueueStop();
      },
      onMemory: (r) => {
        if (r.saved === true) saveStatus.textContent = 'Conversation text saved on this host.';
        else if (r.saved === false && r.reason) saveStatus.textContent = r.reason;
        if (r.memoryChanged) {
          window.dispatchEvent(new Event('stella:memory'));
          loadMemory();
        } else if (r.saved && memoryPanel.open) loadMemory();
        if (r.saved === false && r.reason) memoryNotice.textContent = r.reason;
      },
      getControlContext: () => ({
        ...window.Stella?.getInformationSettings?.(),
        defaultTv:
          window.CC?.context.current()?.tv || document.querySelector('#voice-target').value,
        deviceContext: window.CC?.context.current(),
        model: document.querySelector('#chat-model')?.value || undefined,
      }),
      onControl: (data) => {
        window.StellaActivity?.result('live-command', data);
        if (data.kind === 'command') {
          if ('followupTarget' in data) {
            window.CC.context.clear();
            window.CC.context.seed(data.followupTarget);
          } else window.CC.context.remember({}, data);
          window.CC.updateContext();
        }
        if (data.music) window.dispatchEvent(new CustomEvent('music:result', { detail: data }));
        if (data.kind === 'command' && !data.music) {
          window.CC?.render(data, {}, '/api/stella/live/tools', { silent: true });
          window.dispatchEvent(new Event('cc:refresh'));
        }
        const p = el(
          'p',
          clock() +
            ' · ' +
            (data.kind === 'command' ? 'Result · ' : '') +
            tidy(data.reply || data.error || 'Request finished.'),
          'settings-hint',
        );
        log.append(p);
        log.scrollTop = log.scrollHeight;
        if (data.kind === 'information' && data.sources?.length) {
          const links = el('p', undefined, 'settings-hint');
          links.append(document.createTextNode('Sources: '));
          for (const source of data.sources.slice(0, 8)) {
            try {
              const url = new URL(source.url);
              if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password)
                continue;
              const a = el('a', source.title || url.hostname);
              a.href = url.href;
              a.target = '_blank';
              a.rel = 'noopener noreferrer';
              links.append(a, document.createTextNode(' · '));
            } catch {}
          }
          log.append(links);
        }
        while (log.children.length > 500) log.firstElementChild.remove();
      },
      onState: (s) => {
        window.StellaActivity?.live(s);
        window.StellaMusicFocus?.('live', !!s.active);
        active = s.active;
        status.textContent = s.message;
        start.disabled = test.disabled = active || !configured;
        end.disabled = !active;
        mute.disabled = !s.ready || s.microphone === undefined;
        mute.textContent = s.microphone ? 'Mute microphone' : 'Unmute microphone';
      },
      onTranscript: ({ role, text, final }) => {
        if (text) {
          if (!rows[role]) {
            const article = el('article', undefined, 'stella-message stella-' + role.toLowerCase()),
              p = el('p');
            article.append(el('strong', role + ' · ' + clock()), p);
            log.append(article);
            while (log.children.length > 500) log.firstElementChild.remove();
            rows[role] = p;
          }
          rows[role].textContent += text;
          log.scrollTop = log.scrollHeight;
        }
        if (final) {
          if (rows[role]) rows[role].textContent = tidy(rows[role].textContent);
          delete rows[role];
        }
      },
      onMetrics: (m) => {
        latestResponse = m.lastResponseMs ?? latestResponse ?? m.firstAudioMs;
        if (Number.isFinite(latestResponse))
          timings.textContent =
            'Audio started ' +
            (latestResponse / 1000).toFixed(2) +
            ' s after the test prompt / latest detected speech. Turns: ' +
            (m.turns || 0) +
            ' · Interruptions: ' +
            (m.interruptions || 0);
      },
    });
    window.StellaLive = live;
    let starting = false;
    async function run(microphone) {
      if (starting) return;
      starting = true;
      start.disabled = test.disabled = true;
      try {
        if (window.CCAuth?.ready) await window.CCAuth.ready;
        if (window.Stella?.active) await window.Stella.stop();
        window.CC?.stopSpeech();
        rows = {};
        latestResponse = undefined;
        log.append(
          el('p', 'New conversation · ' + new Date().toLocaleTimeString(), 'settings-hint'),
        );
        timings.textContent = '';
        await live.start({
          microphone,
          text: microphone ? '' : 'Say hello as Stella in one short, friendly sentence.',
          oneShot: !microphone,
        });
      } finally {
        starting = false;
        start.disabled = test.disabled = active || !configured;
      }
    }
    start.onclick = () => run(true);
    test.onclick = () => run(false);
    end.onclick = () => live.end();
    mute.onclick = () => live.mute();
    stopCommands.onclick = async () => {
      stopCommands.disabled = true;
      try {
        await live.stopCommands();
        await loadQueue();
      } catch (e) {
        status.textContent = e.message;
      } finally {
        updateQueueStop();
      }
    };
    const taskPanel = el('details'),
      taskSummary = el('summary', 'Active Live tasks'),
      taskList = el('div');
    taskPanel.append(
      taskSummary,
      el(
        'p',
        'Independent tasks run simultaneously. Actions sharing a device coordinate safely; prerequisites and explicit then/before/after ordering are respected. New speech and additional requests do not cancel them. Say stop or use Stop active tasks to stop remaining tasks. Accepted tasks continue after the voice conversation ends. Completed steps remain in the result if a task stops or times out.',
        'settings-hint',
      ),
      taskList,
    );
    panel.append(taskPanel);
    function updateQueueStop() {
      stopCommands.disabled = localPending + queuePending === 0;
    }
    async function loadQueue() {
      try {
        const response = await fetch('/api/stella/live/tasks'),
          data = await response.json();
        if (!response.ok) throw Error();
        queuePending = data.tasks.length;
        updateQueueStop();
        taskSummary.textContent =
          'Active Live tasks' + (queuePending ? ' - ' + queuePending + ' running' : '');
        taskList.replaceChildren();
        if (!data.tasks.length) taskList.append(el('p', 'No active tasks.'));
        for (const item of data.tasks) if (live.progress?.(item)) break;
        for (const item of data.tasks)
          taskList.append(
            el(
              'p',
              item.state +
                ' - ' +
                item.label +
                (item.detail ? ' · ' + item.detail : '') +
                (item.total ? ' · ' + (item.completed || 0) + '/' + item.total : ''),
            ),
          );
        for (const item of data.recent.slice(0, 5))
          taskList.append(
            el('p', item.state + ' - ' + (item.reply || item.label), 'settings-hint'),
          );
        if (queuePending) taskPanel.open = true;
      } catch {
        taskList.replaceChildren(el('p', 'Could not check active tasks.'));
      }
    }
    loadQueue();
    setInterval(() => {
      if (!document.hidden) loadQueue();
    }, 2000);
    taskPanel.ontoggle = () => {
      if (taskPanel.open) loadQueue();
    };
    const setup = el('details'),
      summary = el('summary', 'Set up Gemini Live');
    setup.append(summary);
    panel.append(setup);
    if (local) {
      setup.append(
        el(
          'p',
          'Use an API key from a project that Google AI Studio labels Free tier, with paid billing disabled. Stella cannot read Google’s billing settings from an API key. This key is encrypted on this host and restored after Command Center restarts. Forget key removes the saved credential.',
          'settings-hint',
        ),
      );
      const link = el('a', 'Open Google AI Studio API keys');
      link.href = 'https://aistudio.google.com/api-keys';
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      setup.append(link);
      const form = el('form'),
        keyLabel = el('label', 'Gemini API key'),
        key = el('input');
      key.type = 'password';
      key.autocomplete = 'off';
      key.spellcheck = false;
      key.maxLength = 200;
      key.id = 'stella-gemini-key';
      keyLabel.htmlFor = key.id;
      keyLabel.append(key);
      form.append(keyLabel);
      const modelLabel = el('label', 'Live model'),
        model = el('select');
      model.id = 'stella-gemini-model';
      modelLabel.htmlFor = model.id;
      modelLabel.append(model);
      form.append(modelLabel);
      const check = el('label', undefined, 'inline-check'),
        confirmed = el('input');
      confirmed.type = 'checkbox';
      confirmed.id = 'stella-gemini-free';
      check.append(
        confirmed,
        document.createTextNode(
          'I checked that this key’s project is on the Free tier and paid billing is disabled.',
        ),
      );
      form.append(check);
      const buttons = el('div', undefined, 'row'),
        use = el('button', 'Use key for this trial'),
        forget = el('button', 'Forget trial key');
      use.type = 'submit';
      forget.type = 'button';
      buttons.append(use, forget);
      form.append(buttons);
      const message = el('p', undefined, 'settings-hint');
      message.setAttribute('role', 'status');
      form.append(message);
      setup.append(form);
      form.onsubmit = async (event) => {
        event.preventDefault();
        live.end();
        use.disabled = true;
        message.textContent = 'Protecting trial key…';
        try {
          const d = await post('config', {
            apiKey: key.value,
            model: model.value,
            billingDisabledConfirmed: confirmed.checked,
          });
          apply(d);
          message.textContent =
            'Live key saved encrypted on this host. It will be restored after a restart.';
          setup.open = false;
        } catch (e) {
          message.textContent = e.message;
        } finally {
          key.value = '';
          use.disabled = false;
        }
      };
      forget.onclick = async () => {
        live.end();
        try {
          apply(await post('config', { operation: 'forget' }));
          message.textContent = 'Trial key forgotten.';
        } catch (e) {
          message.textContent = e.message;
        }
      };
      function apply(d) {
        configured = d.configured;
        connection.textContent = configured
          ? 'Ready · ' +
            d.models.find((m) => m.id === d.model)?.name +
            ' · ' +
            (d.voice || 'Sulafat') +
            ' · free-tier project confirmed · no automatic paid fallback'
          : 'Set up a free-tier Gemini key below to begin.';
        model.replaceChildren(...d.models.map((m) => new Option(m.name, m.id)));
        model.value = d.model;
        start.disabled = test.disabled = active || !configured;
        forget.disabled = !configured;
        if (!configured) setup.open = true;
      }
      fetch('/api/stella/live')
        .then(async (r) => {
          const d = await r.json();
          if (!r.ok) throw Error();
          apply(d);
        })
        .catch(
          () =>
            (connection.textContent =
              'Could not check the live trial setup. Refresh Command Center.'),
        );
    } else {
      setup.append(
        el('p', 'Configure the free-tier Gemini key on the host computer, then refresh this page.'),
      );
      fetch('/api/stella/live')
        .then((r) => r.json())
        .then((d) => {
          configured = d.configured;
          connection.textContent = configured
            ? 'Host is ready for a live trial with ' + (d.voice || 'Sulafat') + '.'
            : 'Set up the trial key on the host computer first.';
          start.disabled = test.disabled = !configured;
        })
        .catch(() => (connection.textContent = 'Could not check trial setup.'));
    }
    const memoryPanel = el('details'),
      memoryTitle = el('summary', 'Live conversation memory'),
      memoryLabel = el('label', undefined, 'inline-check'),
      memoryToggle = el('input'),
      memoryNotice = el('p', 'Checking Live memory...', 'settings-hint'),
      memoryList = el('div'),
      memoryReview = el('details');
    memoryToggle.type = 'checkbox';
    memoryToggle.disabled = true;
    memoryToggle.setAttribute('aria-label', 'Remember Live conversations across sessions');
    memoryLabel.append(
      memoryToggle,
      document.createTextNode('Remember Live conversations across sessions'),
    );
    memoryReview.append(el('summary', 'Review remembered conversations'), memoryList);
    memoryPanel.append(
      memoryTitle,
      memoryLabel,
      memoryNotice,
      el(
        'p',
        'When enabled, Live saves text on the host for up to 30 days, 50 sessions and 500 turns. Paired devices may use this context. Relevant past text and enabled saved facts go to Google for future live replies. Audio is not recorded. Keep credentials and payment details out of chat. Deleting history or changing recall settings ends active live sessions so old context is cleared.',
        'settings-hint',
      ),
      memoryReview,
    );
    panel.append(memoryPanel);
    const memoryRefresh = el('button', 'Refresh remembered conversations'),
      memoryClear = el('button', 'Delete Live conversation history'),
      memoryConfirm = el('div', undefined, 'row'),
      memoryDelete = el('button', 'Delete all Live history'),
      memoryKeep = el('button', 'Keep history');
    for (const b of [memoryRefresh, memoryClear, memoryDelete, memoryKeep]) b.type = 'button';
    memoryConfirm.hidden = true;
    memoryConfirm.append(
      el('span', 'Delete all saved Live conversations? Saved facts and personality stay separate.'),
      memoryDelete,
      memoryKeep,
    );
    const memoryActions = el('div', undefined, 'row');
    memoryActions.append(memoryRefresh, memoryClear);
    memoryPanel.append(memoryActions, memoryConfirm);
    async function loadMemory() {
      if (location.protocol === 'https:') {
        memoryPanel.hidden = true;
        reviewTranscript.hidden = true;
        return;
      }
      try {
        const response = await fetch('/api/stella/live/memory'),
          data = await response.json();
        if (!response.ok) throw Error(data.error || 'Could not read Live memory.');
        memoryToggle.disabled = false;
        memoryToggle.checked = data.enabled;
        memoryNotice.textContent =
          (data.enabled ? 'Memory on' : 'Memory off') +
          ' - ' +
          data.sessionCount +
          ' saved conversations / ' +
          data.turnCount +
          ' text turns.';
        memoryList.replaceChildren();
        if (!data.sessions.length)
          memoryList.append(
            el('p', 'No saved Live conversations. Turn on memory to save new sessions.'),
          );
        for (const session of data.sessions) {
          const detail = el('details'),
            title =
              new Date(session.startedAt).toLocaleString() +
              ' - ' +
              (session.turns[0]?.user || 'Conversation').slice(0, 80),
            body = el('div'),
            remove = el('button', 'Delete this conversation');
          remove.type = 'button';
          detail.append(el('summary', title), body, remove);
          detail.ontoggle = () => {
            if (!detail.open || body.childNodes.length) return;
            for (const turn of session.turns) {
              if (turn.user)
                body.append(el('strong', 'You · ' + clock(turn.at)), el('p', turn.user));
              if (turn.assistant)
                for (const part of turn.assistant.split(/\n+/).filter(Boolean))
                  body.append(
                    el('strong', 'Stella' + (turn.interrupted ? ' (interrupted)' : '')),
                    el('p', tidy(part)),
                  );
              if (turn.completion)
                body.append(
                  el('strong', 'Result · ' + clock(turn.completion.at)),
                  el('p', turn.completion.text),
                );
            }
          };
          remove.onclick = async () => {
            remove.disabled = true;
            live.end('Starting a fresh context after deleting memory.');
            try {
              await post('memory', { operation: 'remove', id: session.id });
              await loadMemory();
            } catch (e) {
              memoryNotice.textContent = e.message;
            } finally {
              remove.disabled = false;
            }
          };
          memoryList.append(detail);
        }
      } catch (e) {
        memoryNotice.textContent = e.message;
      }
    }
    memoryToggle.onchange = async () => {
      memoryToggle.disabled = true;
      live.end('Live memory settings changed. Start a new conversation when ready.');
      try {
        await post('memory', { operation: 'configure', enabled: memoryToggle.checked });
        await loadMemory();
      } catch (e) {
        memoryNotice.textContent = e.message;
        memoryToggle.disabled = false;
      }
    };
    memoryRefresh.onclick = loadMemory;
    memoryClear.onclick = () => {
      memoryConfirm.hidden = false;
    };
    memoryKeep.onclick = () => {
      memoryConfirm.hidden = true;
    };
    memoryDelete.onclick = async () => {
      memoryDelete.disabled = true;
      live.end('Live history cleared. Start a fresh conversation when ready.');
      try {
        await post('memory', { operation: 'clear' });
        memoryConfirm.hidden = true;
        await loadMemory();
      } catch (e) {
        memoryNotice.textContent = e.message;
      } finally {
        memoryDelete.disabled = false;
      }
    };
    memoryPanel.ontoggle = () => {
      if (memoryPanel.open) loadMemory();
    };
    window.addEventListener('stella:memory', () => {
      if (memoryPanel.open) loadMemory();
    });
    loadMemory();
    const knowledgePanel = el('details'),
      knowledgeTitle = el('summary', 'What Stella knows about Command Center'),
      knowledgeBody = el('div'),
      knowledgeRefresh = el('button', 'Refresh project information');
    knowledgeRefresh.type = 'button';
    knowledgePanel.append(knowledgeTitle, knowledgeRefresh, knowledgeBody);
    panel.append(knowledgePanel);
    let knowledgeLoaded = false;
    async function loadKnowledge() {
      knowledgeRefresh.disabled = true;
      knowledgeBody.replaceChildren(el('p', 'Reading saved project information...'));
      try {
        const response = await fetch('/api/stella/knowledge'),
          data = await response.json();
        if (!response.ok || data.readOnly !== true)
          throw Error('Could not read project information.');
        knowledgeBody.replaceChildren(
          el(
            'p',
            'Stella can explain these saved steps and features. Reading them does not activate any controls. Current TV state still needs a status check.',
            'settings-hint',
          ),
        );
        for (const routine of data.routines || []) {
          const section = el('section');
          section.append(el('h3', routine.name));
          if (routine.unavailable) section.append(el('p', routine.reason));
          else {
            const steps = el('ol');
            for (const step of routine.steps || []) steps.append(el('li', step.description));
            section.append(steps);
          }
          knowledgeBody.append(section);
        }
        const features = el('ul');
        for (const feature of data.capabilities?.supported || [])
          features.append(el('li', feature));
        knowledgeBody.append(
          el('h3', 'Features Stella can explain'),
          features,
          el('p', data.voice?.runsOn || ''),
          el(
            'p',
            data.memory?.live || 'Live memory settings are shown in the memory controls.',
            'settings-hint',
          ),
        );
        knowledgeLoaded = true;
      } catch (e) {
        knowledgeBody.replaceChildren(el('p', e.message));
      } finally {
        knowledgeRefresh.disabled = false;
      }
    }
    knowledgePanel.ontoggle = () => {
      if (knowledgePanel.open && !knowledgeLoaded) loadKnowledge();
    };
    knowledgeRefresh.onclick = loadKnowledge;
    document.addEventListener('visibilitychange', () => {
      if (document.hidden && live.isActive())
        live.end('Live conversation ended when the page was hidden.');
    });
    window.addEventListener('pagehide', () => live.end());
  });
})();
