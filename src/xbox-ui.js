(() => {
  const make = (tag, text, cls) => {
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
    if (!r.ok) throw Error(data.error || 'Xbox request failed.');
    return data;
  };
  const root = make('section', undefined, 'card xbox-card');
  root.id = 'xbox-panel';
  root.setAttribute('aria-label', 'Xbox Series X');
  const heading = make('div', undefined, 'heading'),
    title = make('div'),
    badge = make('span', 'Not connected', 'status');
  title.append(make('div', 'BOTTOM TV · HDMI 1', 'eyebrow'), make('h2', 'Xbox Series X'));
  heading.append(title, badge);
  const status = make('p', 'Connect your Microsoft account to begin.'),
    notice = make('p', '', 'xbox-notice');
  notice.setAttribute('role', 'status');
  notice.setAttribute('aria-live', 'polite');
  let busy = false,
    lastData = null,
    polling = false,
    previousConnected = false,
    artKey = null;
  const btn = (text, fn, control = false) => {
    const b = make('button', text);
    b.type = 'button';
    b.onclick = async () => {
      if (busy) return;
      busy = true;
      b.disabled = true;
      notice.textContent = 'Working…';
      try {
        await fn();
      } catch (e) {
        notice.textContent = e.message;
      } finally {
        busy = false;
        await refresh();
        if (!control || (lastData?.account.connected && lastData.consoleId)) b.disabled = false;
      }
    };
    if (control) b.dataset.xboxControl = '1';
    return b;
  };
  const send = async (action, url) => {
    const d = await request('/api/command', { tv: 'bottom', action, url });
    const failed = d.results?.find((r) => !r.ok);
    if (failed) throw Error(failed.error);
    notice.textContent =
      d.message || d.results?.map((r) => r.message || 'Command accepted.').join(' · ') || 'Done.';
    window.dispatchEvent(new Event('cc:refresh'));
    return d;
  };
  const scene = async (name) => {
    const d = await request('/api/command', { tv: 'both', action: 'routineRun', url: name });
    const failed = d.results?.find((r) => !r.ok);
    if (failed) throw Error(failed.error);
    notice.textContent = d.message;
    window.dispatchEvent(new Event('cc:refresh'));
  };
  const connect = btn('Connect Xbox', async () => {
      await request('/api/xbox/connect', {});
      notice.textContent = 'Enter the code below on Microsoft’s sign-in page.';
    }),
    authRow = make('div', undefined, 'row');
  const scan = btn('Find my console', async () => {
    await request('/api/xbox/discover', {});
    await refresh(true);
    notice.textContent = 'Console list refreshed.';
  });
  authRow.append(connect, scan);
  const authBox = make('div', undefined, 'xbox-auth'),
    code = make('strong'),
    authLink = make('a', 'Open Microsoft sign-in');
  authLink.target = '_blank';
  authLink.rel = 'noopener noreferrer';
  const cancelSignIn = btn('Cancel sign-in', async () => {
    const account = await request('/api/xbox/cancel-signin', {});
    authBox.hidden = true;
    code.textContent = '';
    authLink.removeAttribute('href');
    notice.textContent = account.connected
      ? 'Sign-in canceled. Your existing Xbox connection is unchanged.'
      : 'Sign-in canceled.';
    connect.focus();
  });
  const authActions = make('div', undefined, 'row');
  authActions.append(authLink, cancelSignIn);
  authBox.append(
    make('p', 'Sign in with the Microsoft account linked to your Xbox. Enter this code:'),
    code,
    authActions,
  );
  authBox.hidden = true;
  const consoleBox = make('div', undefined, 'row'),
    consoles = make('select');
  consoles.setAttribute('aria-label', 'Xbox console');
  consoleBox.append(
    consoles,
    btn('Use this console', async () => {
      await request('/api/xbox/select', { id: consoles.value });
      notice.textContent = 'Console selected. Refresh its library next.';
    }),
  );
  consoleBox.hidden = true;
  const hero = make('div', undefined, 'xbox-now'),
    art = make('img'),
    nowText = make('div');
  art.hidden = true;
  art.alt = 'Current Xbox game artwork';
  hero.append(art, nowText);
  const scenes = make('div', undefined, 'row');
  scenes.append(
    btn('▶ Start gaming', () => scene('Start gaming'), true),
    btn('Take a break', () => scene('Gaming break'), true),
    btn('Done gaming', () => scene('Done gaming'), true),
  );
  const favorites = make('div', undefined, 'xbox-favorites');
  const remote = make('details', undefined, 'remote-controls');
  remote.append(make('summary', 'Xbox remote'));
  const power = make('div', undefined, 'row');
  power.append(
    btn('Wake console', () => send('xboxPowerOn'), true),
    btn('Sleep console', () => send('xboxPowerDown'), true),
    btn('Xbox Home', () => send('xboxHome'), true),
    btn('Back', () => send('xboxBack'), true),
  );
  remote.append(power);
  const dpad = make('div', undefined, 'dpad');
  for (const item of [
    null,
    ['Up', '↑'],
    null,
    ['Left', '←'],
    ['A', 'A · Select'],
    ['Right', '→'],
    null,
    ['Down', '↓'],
    null,
  ]) {
    if (item) dpad.append(btn(item[1], () => send('xboxButton', item[0]), true));
    else dpad.append(make('span', '', 'empty'));
  }
  remote.append(dpad);
  const keys = make('div', undefined, 'row');
  for (const key of ['B', 'X', 'Y', 'Menu', 'View', 'Nexus'])
    keys.append(btn(key === 'Nexus' ? 'Xbox guide' : key, () => send('xboxButton', key), true));
  remote.append(keys);
  const media = make('div', undefined, 'row');
  media.append(
    btn('Play media', () => send('xboxPlay'), true),
    btn('Pause media', () => send('xboxPause'), true),
  );
  remote.append(
    media,
    make(
      'p',
      'Media controls do not pause gameplay. Use the bottom TV’s volume control for sound.',
    ),
  );
  const text = make('input');
  text.placeholder = 'Text for an Xbox search or text field';
  text.maxLength = 500;
  text.setAttribute('aria-label', 'Text to send to Xbox');
  remote.append(
    text,
    btn(
      'Send text',
      async () => {
        await send('xboxText', text.value);
        text.value = '';
      },
      true,
    ),
  );
  const library = make('details', undefined, 'xbox-library'),
    libraryList = make('div'),
    filter = make('input');
  filter.placeholder = 'Filter games and apps';
  filter.setAttribute('aria-label', 'Filter Xbox library');
  library.append(
    make('summary', 'Games, apps & shortcuts'),
    make(
      'p',
      'Refresh to read installed titles. Add favorites, spoken aliases, or choose “my usual game.”',
    ),
    btn(
      'Refresh Xbox library',
      async () => {
        await request('/api/xbox/library', {});
        notice.textContent = 'Installed Xbox titles refreshed.';
      },
      true,
    ),
    filter,
    libraryList,
  );
  const note = make(
    'p',
    'Start gaming wakes Xbox and selects bottom HDMI 1. Break sets bottom volume to zero. Done gaming requests console sleep. Edit these steps in Manage routines.',
    'xbox-help',
  );
  const settings = make('details');
  settings.append(
    make('summary', 'Connection settings'),
    make(
      'p',
      'Microsoft credentials are encrypted for your Windows account. Console status uses Xbox’s online service. Command Center and this computer must stay running.',
    ),
    btn('Refresh Xbox status', () => refresh(true)),
    btn('Disconnect Microsoft account', async () => {
      await request('/api/xbox/disconnect', {});
      notice.textContent = 'Xbox account disconnected.';
    }),
  );
  root.append(
    heading,
    status,
    authRow,
    authBox,
    consoleBox,
    hero,
    scenes,
    favorites,
    note,
    notice,
    remote,
    library,
    settings,
  );
  document.querySelector('#cards').before(root);
  const css = make('style');
  css.textContent =
    '.xbox-card [hidden]{display:none!important}.xbox-card{margin:18px 0 24px;border-color:rgba(104,190,110,.42);background:linear-gradient(125deg,rgba(20,43,37,.96),rgba(18,28,46,.96))}.xbox-card .eyebrow{color:#98d59b}.xbox-card h2{margin:6px 0}.xbox-card .row{margin:12px 0}.xbox-card .xbox-notice{color:#b3e9b5;min-height:22px}.xbox-card .xbox-auth{padding:16px;border:1px solid #52795a;border-radius:12px;margin:16px 0}.xbox-auth strong{display:block;font-size:30px;letter-spacing:4px;margin:12px 0}.xbox-auth a{color:#b2e5bd}.xbox-card details{margin-top:18px}.xbox-card .xbox-help{font-size:13px;color:#b1c2c4}.xbox-favorites{display:flex;gap:10px;flex-wrap:wrap}.xbox-favorites button{border-color:#467b50}.xbox-now{display:flex;gap:20px;align-items:center;margin:14px 0}.xbox-now img{width:110px;height:140px;object-fit:contain;border-radius:12px}.xbox-now p{margin:5px 0}.xbox-library .feature-item label{margin-top:10px}.xbox-library input[type=checkbox]{width:auto;margin-right:8px}body.gaming-view .xbox-card{box-shadow:0 0 50px rgba(49,153,66,.15)}';
  document.head.append(css);
  let librarySignature = '';
  function renderLibrary(data) {
    const signature = JSON.stringify([data.apps, data.usualGame, filter.value]);
    if (signature === librarySignature) return;
    librarySignature = signature;
    libraryList.replaceChildren();
    favorites.replaceChildren();
    for (const a of data.apps.filter((a) => a.favorite))
      favorites.append(btn('▶ ' + a.name, () => send('xboxLaunch', a.id), true));
    for (const a of data.apps.filter((a) =>
      [a.name, ...(a.aliases || [])].join(' ').toLowerCase().includes(filter.value.toLowerCase()),
    )) {
      const row = make('details', undefined, 'feature-item');
      row.append(make('summary', a.name + (a.id === data.usualGame ? ' · usual game' : '')));
      const aliases = make('input');
      aliases.value = (a.aliases || []).join(', ');
      aliases.placeholder = 'Aliases, separated by commas';
      aliases.setAttribute('aria-label', a.name + ' aliases');
      const favorite = make('input');
      favorite.type = 'checkbox';
      favorite.checked = a.favorite === true;
      const fLabel = make('label', 'Favorite ');
      fLabel.prepend(favorite);
      const usual = make('input');
      usual.type = 'checkbox';
      usual.checked = data.usualGame === a.id;
      const uLabel = make('label', 'My usual game ');
      uLabel.prepend(usual);
      row.append(
        btn('Launch ' + a.name, () => send('xboxLaunch', a.id), true),
        aliases,
        fLabel,
        uLabel,
        btn(
          'Save shortcut',
          async () => {
            await request('/api/xbox/edit', {
              id: a.id,
              aliases: aliases.value
                .split(',')
                .map((s) => s.trim())
                .filter(Boolean),
              favorite: favorite.checked,
              usual: usual.checked,
            });
            notice.textContent = 'Shortcut saved.';
          },
          true,
        ),
      );
      libraryList.append(row);
    }
    if (!data.apps.length)
      libraryList.append(
        make(
          'p',
          'No library loaded yet. Connect Xbox, find your console, then refresh its library.',
        ),
      );
  }
  async function refresh(force = false) {
    if (polling) return;
    polling = true;
    try {
      const data = await request('/api/xbox/status' + (force ? '?force=1' : ''));
      lastData = data;
      const account = data.account,
        connected = account.connected;
      connect.textContent = connected
        ? 'Reconnect Xbox'
        : account.pending
          ? 'Sign-in in progress'
          : 'Connect Xbox';
      scan.hidden = !connected;
      authBox.hidden = !account.pending;
      if (account.pending) {
        code.textContent = account.pending.userCode;
        authLink.href = account.pending.verificationUri;
      } else {
        code.textContent = '';
        authLink.removeAttribute('href');
        if (notice.textContent === 'Enter the code below on Microsoft’s sign-in page.')
          notice.textContent = '';
      }
      if (account.error) notice.textContent = account.error;
      if (connected && !previousConnected) {
        previousConnected = true;
        request('/api/xbox/discover', {})
          .then(() => refresh(true))
          .catch((e) => (notice.textContent = e.message));
      } else if (!connected) previousConnected = false;
      badge.textContent = !connected
        ? 'Not connected'
        : data.error
          ? 'Connection issue'
          : data.console?.power || 'Connected';
      badge.classList.toggle('online', connected && !data.error);
      status.textContent =
        data.error ||
        (!connected
          ? 'Link your Microsoft account to control your Series X.'
          : !data.consoleId
            ? 'Find and select your Series X.'
            : 'Bottom TV · HDMI 1 · ' +
              (data.checkedAt
                ? 'Checked ' + new Date(data.checkedAt).toLocaleTimeString()
                : 'Status not checked yet'));
      if (
        JSON.stringify([...consoles.options].map((o) => o.value)) !==
        JSON.stringify(data.consoles.map((c) => c.id))
      ) {
        consoles.replaceChildren();
        for (const c of data.consoles) {
          const o = make('option', c.name + ' · ' + c.type);
          o.value = c.id;
          consoles.append(o);
        }
      }
      if (data.consoleId) consoles.value = data.consoleId;
      consoleBox.hidden = data.consoles.length < 2;
      nowText.replaceChildren(
        make('strong', data.console?.title || data.accountActivity?.title || 'Your gaming setup'),
        make(
          'p',
          data.console
            ? 'Power: ' + data.console.power + ' · Media: ' + data.console.playback
            : 'Ready for Microsoft sign-in',
        ),
      );
      if (!data.console?.title && data.accountActivity)
        nowText.append(
          make(
            'small',
            'From Xbox account activity · console title unavailable · checked ' +
              new Date(data.accountActivity.checkedAt).toLocaleTimeString(),
          ),
        );
      document.body.classList.toggle('gaming-view', connected && data.console?.power === 'On');
      renderLibrary(data);
      const active = data.apps.find((a) => a.aumid && a.aumid === data.console?.aumid);
      const nextArt = active?.id || data.accountActivity?.productId || null;
      if (nextArt !== artKey) {
        artKey = nextArt;
        art.hidden = true;
        if (nextArt)
          request('/api/xbox/art?id=' + encodeURIComponent(nextArt))
            .then((d) => {
              if (artKey === nextArt && d.url) {
                art.src = d.url;
                art.hidden = false;
              }
            })
            .catch(() => {});
      }
      for (const b of root.querySelectorAll('[data-xbox-control]'))
        b.disabled = busy || !connected || !data.consoleId;
    } catch (e) {
      status.textContent = e.message;
    } finally {
      polling = false;
    }
  }
  filter.oninput = () => lastData && renderLibrary(lastData);
  art.onerror = () => (art.hidden = true);
  window.addEventListener('cc:refresh', () => refresh(true));
  refresh();
  setInterval(() => {
    if (!document.hidden) refresh();
  }, 5000);
})();
