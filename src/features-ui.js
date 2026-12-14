(() => {
  const $ = (tag, text, cls) => {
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
    const data = await r.json();
    if (!r.ok) throw Error(data.error || 'Request failed');
    return data;
  };
  const select = (options) => {
    const e = $('select');
    for (const [value, label] of options) {
      const o = $('option', label);
      o.value = value;
      e.append(o);
    }
    return e;
  };
  const tvOptions = [
    ['top', 'Top TV'],
    ['bottom', 'Bottom TV'],
    ['both', 'Both TVs'],
  ];
  const button = (text, fn) => {
    const e = $('button', text);
    e.type = 'button';
    e.onclick = async () => {
      e.disabled = true;
      try {
        await fn();
      } catch (err) {
        notice.textContent = err.message;
      } finally {
        e.disabled = false;
      }
    };
    return e;
  };
  const field = (label, control) => {
    const e = $('label', label);
    e.append(control);
    return e;
  };
  const input = (value = '', placeholder = '') => {
    const e = $('input');
    e.value = value;
    e.placeholder = placeholder;
    return e;
  };
  const time = (value) =>
    value
      ? new Date(value).toLocaleTimeString([], {
          hour: 'numeric',
          minute: '2-digit',
          second: '2-digit',
        })
      : 'Not checked';
  const root = $('section', undefined, 'card features');
  root.id = 'features';
  const notice = $('p', 'Ready.', 'feature-notice');
  notice.setAttribute('role', 'status');
  notice.setAttribute('aria-live', 'polite');
  root.append($('h2', 'Your Command Center'), notice);
  const tabs = $('div', undefined, 'row feature-tabs');
  root.append(tabs);
  const panels = {};
  for (const [key, name] of [
    ['routines', 'Routines'],
    ['timers', 'Sleep timers'],
    ['apps', 'Apps & aliases'],
    ['activity', 'Recent activity'],
  ]) {
    const panel = $('div', undefined, 'feature-panel');
    panel.hidden = key !== 'routines';
    panels[key] = panel;
    const b = button(name, () => {
      for (const [k, p] of Object.entries(panels)) p.hidden = k !== key;
      for (const item of tabs.children) item.setAttribute('aria-pressed', String(item === b));
    });
    b.dataset.panel = key;
    b.setAttribute('aria-pressed', String(key === 'routines'));
    tabs.append(b);
    root.append(panel);
  }
  window.addEventListener('cc:open-panel', (e) => {
    const key = typeof e.detail === 'string' ? e.detail : e.detail.key;
    const b = [...tabs.children].find((b) => b.dataset.panel === key);
    if (b) b.click();
    if (e.detail?.tv) {
      appTV.value = e.detail.tv;
      loadApps().catch((err) => (notice.textContent = err.message));
    }
  });
  document.querySelector('#cards').after(root);
  // Read-only state: unknown and stale values are explicit.
  const liveBoxes = {};
  for (const tv of ['top', 'bottom']) {
    const box = $('div', 'Loading TV details…', 'live-details');
    document
      .querySelector('#status-' + tv)
      .closest('section')
      .append(box);
    liveBoxes[tv] = box;
  }
  let polling = false;
  async function liveStatus(force = false) {
    if (polling) return;
    polling = true;
    try {
      const data = await request('/api/live' + (force === true ? '?force=1' : ''));
      for (const tv of ['top', 'bottom']) {
        const s = data[tv];
        const box = liveBoxes[tv];
        box.replaceChildren();
        for (const text of [
          s.connection === 'device'
            ? `Power: ${s.power || 'unknown'} · App: ${s.app || 'unknown'}`
            : `Connection: ${s.connection}`,
          s.connectionInfo && s.connectionInfo.state !== 'connected'
            ? s.connectionInfo.message +
              (s.connectionInfo.nextRetryAt > Date.now()
                ? ' Next retry ' + time(s.connectionInfo.nextRetryAt)
                : '')
            : '',
          `Input: ${s.input || 'unknown'} · Volume: ${s.volume ?? 'unknown'} · Playback: ${s.playback || 'unknown'}`,
          s.title || '',
          `Checked ${time(s.checkedAt)}${s.error ? ' · ' + s.error : ''}`,
        ])
          if (text) box.append($('p', text));
      }
      window.dispatchEvent(new CustomEvent('cc:live', { detail: data }));
    } catch (e) {
      for (const box of Object.values(liveBoxes))
        box.textContent = 'Live details unavailable: ' + e.message;
    } finally {
      polling = false;
    }
  }
  window.addEventListener('cc:refresh', () => liveStatus(true));
  // Activity history.
  const activityTarget = select([['', 'All TVs'], ...tvOptions.slice(0, 2), ['system', 'System']]),
    history = $('ol', undefined, 'activity-list');
  panels.activity.append(
    $(
      'p',
      'Attempts, command results and observed playback changes are recorded separately. A disappeared ad overlay does not prove the video resumed.',
    ),
    activityTarget,
    button('Refresh history', loadHistory),
    history,
  );
  async function loadHistory() {
    try {
      const data = await request(
        '/api/activity?limit=100&tv=' + encodeURIComponent(activityTarget.value),
      );
      history.replaceChildren();
      for (const event of data.entries) {
        const row = $('li');
        row.append(
          $(
            'strong',
            `${new Date(event.time).toLocaleDateString()} ${time(event.time)} · ${event.tv} · ${event.outcome}`,
          ),
          $('p', `${event.message} (${event.source})`),
        );
        history.append(row);
      }
      if (!data.entries.length) history.append($('li', 'No activity recorded yet.'));
    } catch (e) {
      notice.textContent = e.message;
    }
  }
  activityTarget.onchange = loadHistory;
  // Editable saved routines. Nothing executes when creating or editing.
  const routineList = $('div'),
    editor = $('form'),
    routineName = input('', 'Routine name'),
    rows = $('div'),
    routineResult = $('div');
  let editingId;
  const actions = [
    ['xboxPowerOn', 'Wake Xbox'],
    ['xboxPowerDown', 'Sleep Xbox'],
    ['xboxLaunch', 'Launch Xbox game/app'],
    ['xboxButton', 'Xbox button'],
    ['xboxHome', 'Xbox Home'],
    ['xboxBack', 'Xbox Back'],
    ['xboxPlay', 'Xbox media play'],
    ['xboxPause', 'Xbox media pause'],
    ['volumeSet', 'Set exact volume'],
    ['appOpen', 'Open installed app'],
    ['youtube', 'Open YouTube'],
    ['savedRandom', 'Random saved video'],
    ['recommendedPlay', 'Play recommendation'],
    ['recommendedHome', 'Show recommendations'],
    ['youtubeSearch', 'Search YouTube (no playback)'],
    ['videoSearch', 'Find and play YouTube video'],
    ['qualityMax', 'Maximum video quality'],
    ['inputSet', 'Switch input'],
    ['powerOn', 'Power on'],
    ['powerDown', 'Power down'],
    ['play', 'Resume'],
    ['pause', 'Pause'],
    ['home', 'Home'],
    ['back', 'Back'],
    ['mute', 'Toggle mute'],
    ['volumeUp', 'Volume up'],
    ['volumeDown', 'Volume down'],
    ['adPause', 'Pause ad skipping'],
    ['adResume', 'Resume ad skipping'],
    ['adEnable', 'Enable ad skipping'],
    ['adDisable', 'Disable ad skipping'],
  ];
  const queryHint = {
    xboxLaunch: 'Installed title, alias, or my usual game',
    xboxButton: 'A, B, X, Y, Up, Down, Left, Right, Menu, View, Nexus',
    adPause: 'Pause minutes 1–1440',
    volumeSet: 'Volume 0–100',
    appOpen: 'App name',
    recommendedPlay: 'random, position 1–10, or title',
    youtubeSearch: 'Channel, creator or topic; shows results only',
    videoSearch: 'Video to play',
    inputSet: 'hdmi1, hdmi2, hdmi3, av, or home',
    savedRandom: 'Optional category, or favorites',
  };
  function stepRow(step = { tv: 'top', action: 'volumeSet', count: 1, query: '10' }) {
    const row = $('div', undefined, 'routine-step'),
      target = select(tvOptions),
      action = select(actions),
      query = input(step.query),
      count = input(String(step.count));
    target.value = step.tv;
    action.value = step.action;
    count.type = 'number';
    count.min = 1;
    count.max = 5;
    function changed() {
      query.disabled = !queryHint[action.value];
      query.placeholder = queryHint[action.value] || 'No setting needed';
      if (query.disabled) query.value = '';
      count.disabled = !['volumeUp', 'volumeDown'].includes(action.value);
      if (count.disabled) count.value = 1;
    }
    row.append(
      field('TV', target),
      field('Action', action),
      field('Setting', query),
      field('Repeat', count),
      button('↑', () => {
        if (row.previousElementSibling) rows.insertBefore(row, row.previousElementSibling);
      }),
      button('↓', () => {
        if (row.nextElementSibling) rows.insertBefore(row.nextElementSibling, row);
      }),
      button('Remove step', () => row.remove()),
    );
    row.read = () => ({
      tv: target.value,
      action: action.value,
      query: query.disabled ? '' : query.value.trim(),
      count: Number(count.value),
    });
    action.onchange = changed;
    changed();
    rows.append(row);
  }
  function editRoutine(r) {
    editingId = r?.id;
    routineName.value = r?.name || '';
    rows.replaceChildren();
    (r?.steps || [{ tv: 'top', action: 'volumeSet', count: 1, query: '10' }]).forEach(stepRow);
    routineResult.textContent = r ? 'Editing ' + r.name : 'New routine';
  }
  const templates = {
    morning: {
      name: 'Morning',
      steps: [
        { tv: 'top', action: 'volumeSet', count: 1, query: '5' },
        { tv: 'top', action: 'savedRandom', count: 1, query: '' },
      ],
    },
    sports: {
      name: 'Watch sports',
      steps: [
        { tv: 'bottom', action: 'volumeSet', count: 1, query: '10' },
        { tv: 'bottom', action: 'appOpen', count: 1, query: 'ESPN' },
      ],
    },
    quiet: {
      name: 'Quiet mode',
      steps: [{ tv: 'both', action: 'volumeSet', count: 1, query: '0' }],
    },
  };
  const template = select([
    ['', 'Choose a template'],
    ['morning', 'Morning'],
    ['sports', 'Watch sports'],
    ['quiet', 'Quiet mode'],
  ]);
  template.onchange = () => {
    if (templates[template.value]) editRoutine(templates[template.value]);
  };
  editor.append(
    field('Routine name', routineName),
    rows,
    button('Add step', () => stepRow()),
    button('Save routine', async () => {
      await request('/api/routines', {
        id: editingId,
        name: routineName.value,
        steps: [...rows.children].map((r) => r.read()),
      });
      notice.textContent = 'Routine saved. It has not been run.';
      editRoutine();
      await loadRoutines();
    }),
  );
  editor.onsubmit = (e) => e.preventDefault();
  panels.routines.append(
    $(
      'p',
      'Routines start independent TV and Xbox actions together. Power checks finish before dependent input changes; actions using the same device coordinate safely. A failure stops dependent actions while other branches can finish. Say “run routine Quiet mode and shuffle my playlist” to include music.',
    ),
    routineList,
    button('New routine', () => editRoutine()),
    template,
    routineResult,
    editor,
  );
  async function loadRoutines() {
    const data = await request('/api/routines');
    routineList.replaceChildren();
    for (const r of data.routines) {
      const row = $('div', undefined, 'feature-item');
      row.append(
        $('strong', r.name),
        $(
          'p',
          r.steps
            .map(
              (s) =>
                `${s.tv}: ${actions.find((a) => a[0] === s.action)?.[1] || s.action}${s.query ? ' ' + s.query : ''}`,
            )
            .join(' · '),
        ),
        button('Run', async () => {
          notice.textContent = 'Running ' + r.name + '…';
          const result = await request('/api/routines/run', { id: r.id });
          notice.textContent = result.message;
          routineResult.replaceChildren();
          for (const item of result.results)
            routineResult.append(
              $('p', `${item.tv}: ${item.ok ? item.message || item.action : item.error}`),
            );
          await loadHistory();
        }),
        button('Edit', () => editRoutine(r)),
        button('Delete', async () => {
          if (!confirm('Delete routine “' + r.name + '”?')) return;
          await request('/api/routines', { operation: 'remove', id: r.id });
          await loadRoutines();
        }),
      );
      routineList.append(row);
    }
  }
  // Timers remain visible and cancelable while pending.
  const timerTV = select(tvOptions),
    minutes = input('45'),
    timerList = $('div');
  minutes.type = 'number';
  minutes.min = 1;
  minutes.max = 1440;
  panels.timers.append(
    $(
      'p',
      'Power down after the selected delay. Pending timers keep Command Center running after the dashboard closes. This computer must stay awake; a missed deadline fires when it wakes.',
    ),
    field('TV', timerTV),
    field('Minutes', minutes),
    button('Set sleep timer', async () => {
      const d = await request('/api/timers', { tv: timerTV.value, minutes: Number(minutes.value) });
      notice.textContent = d.message;
      await loadTimers();
    }),
    button('Cancel all timers', async () => {
      await request('/api/timers', { operation: 'cancel', tv: 'both' });
      await loadTimers();
    }),
    timerList,
  );
  let timers = [];
  async function loadTimers() {
    const d = await request('/api/timers');
    timers = d.timers;
    renderTimers();
  }
  function renderTimers() {
    timerList.replaceChildren();
    for (const t of timers) {
      const remaining = Math.max(0, Math.ceil((t.dueAt - Date.now()) / 1000)),
        row = $('div', undefined, 'feature-item');
      row.append(
        $('strong', `${t.tv} TV · ${t.state}`),
        $(
          'p',
          t.state === 'pending'
            ? `${Math.floor(remaining / 60)}m ${remaining % 60}s remaining · ${new Date(t.dueAt).toLocaleString()}`
            : t.error || 'Powering down…',
        ),
      );
      if (t.state === 'pending')
        row.append(
          button('Cancel', async () => {
            await request('/api/timers', { operation: 'cancel', tv: t.tv, id: t.id });
            await loadTimers();
          }),
        );
      timerList.append(row);
    }
    if (!timers.length) timerList.append($('p', 'No pending sleep timers.'));
  }
  // App catalog: scan only when explicitly requested, then edit locally saved names.
  const appTV = select(tvOptions.slice(0, 2)),
    appList = $('div'),
    appFilter = input('', 'Filter apps');
  let appData = [];
  async function loadApps() {
    const d = await request('/api/apps?tv=' + appTV.value);
    appData = d.apps;
    renderApps();
  }
  function renderApps() {
    appList.replaceChildren();
    const filter = appFilter.value.toLowerCase();
    for (const app of appData.filter((a) =>
      [a.name, a.package, ...a.aliases].some((v) => v.toLowerCase().includes(filter)),
    )) {
      const row = $('details', undefined, 'feature-item'),
        name = input(app.name),
        aliases = input(app.aliases.join(', ')),
        favorite = input();
      favorite.type = 'checkbox';
      favorite.style.width = 'auto';
      favorite.checked = app.favorite === true;
      row.append(
        $('summary', app.name),
        $('small', app.package),
        field('App name', name),
        field('Aliases, separated by commas', aliases),
        field('Show as a quick app button', favorite),
        button('Save names', async () => {
          await request('/api/apps', {
            operation: 'edit',
            tv: appTV.value,
            package: app.package,
            name: name.value,
            aliases: aliases.value
              .split(',')
              .map((s) => s.trim())
              .filter(Boolean),
            favorite: favorite.checked,
          });
          notice.textContent = 'App names and quick button saved.';
          await loadApps();
          window.dispatchEvent(new Event('cc:apps-changed'));
        }),
        button('Open app', async () => {
          await request('/api/command', {
            tv: appTV.value,
            action: 'appOpen',
            url: app.package,
          }).then((d) => {
            if (d.results.some((x) => !x.ok)) throw Error(d.results.find((x) => !x.ok).error);
          });
          notice.textContent = 'App opened.';
        }),
      );
      appList.append(row);
    }
    if (!appData.length)
      appList.append(
        $(
          'p',
          'Scan this TV to discover its installed apps. Unknown apps initially show their package names; give them a friendly name or alias.',
        ),
      );
  }
  panels.apps.append(
    $(
      'p',
      'Each TV has its own catalog. Scanning reads installed apps without opening them. Names and aliases are saved on this computer.',
    ),
    appTV,
    button('Scan installed apps', async () => {
      notice.textContent = 'Reading installed apps…';
      await request('/api/apps', { operation: 'scan', tv: appTV.value });
      await loadApps();
      notice.textContent = 'App catalog refreshed.';
    }),
    appFilter,
    appList,
  );
  appTV.onchange = () => loadApps().catch((e) => (notice.textContent = e.message));
  appFilter.oninput = renderApps;
  editRoutine();
  liveStatus();
  Promise.all([loadHistory(), loadRoutines(), loadTimers(), loadApps()]).catch(
    (e) => (notice.textContent = e.message),
  );
  setInterval(() => {
    liveStatus();
    loadTimers().catch(() => {});
    if (!panels.activity.hidden) loadHistory();
  }, 12000);
  setInterval(renderTimers, 1000);
})();
