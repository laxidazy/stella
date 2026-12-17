const path = require('node:path'),
  { randomUUID } = require('node:crypto');
const { STATE, load, write } = require('./storage.cjs');
const KEYS = new Set(['A', 'B', 'X', 'Y', 'Up', 'Down', 'Left', 'Right', 'Menu', 'View', 'Nexus']);
const SIMPLE = {
  powerOn: ['Power', 'WakeUp'],
  powerDown: ['Power', 'TurnOff'],
  home: ['Shell', 'GoHome'],
  back: ['Shell', 'GoBack'],
  play: ['Media', 'Play'],
  pause: ['Media', 'Pause'],
  next: ['Media', 'Next'],
  previous: ['Media', 'Previous'],
};
const normalize = (s) =>
  String(s)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
function createXbox({
  auth,
  file = path.join(STATE, 'xbox.json'),
  fetcher = fetch,
  now = Date.now,
  wait = (ms) => new Promise((r) => setTimeout(r, ms)),
} = {}) {
  const state = load(file, { consoleId: null, apps: [], preferences: {}, usualGame: null });
  let consoles = [],
    current = null,
    checkedAt = 0,
    lastError = '',
    refreshing,
    webPromise,
    accountActivity = null,
    presenceChecked = 0;
  const sessionId = randomUUID(),
    artCache = new Map();
  const save = () => write(file, state);
  async function api(endpoint, body, extraHeaders, recovered = false) {
    if (!webPromise) webPromise = auth.getWebToken().finally(() => (webPromise = null));
    const header = await webPromise;
    let r;
    try {
      r = await fetcher('https://xccs.xboxlive.com' + endpoint, {
        redirect: 'error',
        method: body ? 'POST' : 'GET',
        headers: {
          Authorization: header,
          'x-xbl-contract-version': '4',
          skillplatform: 'RemoteManagement',
          'Content-Type': 'application/json',
          ...extraHeaders,
        },
        ...(body ? { body: JSON.stringify(body) } : {}),
        signal: AbortSignal.timeout(20000),
      });
    } catch {
      throw Error('Xbox could not be reached. Check the internet connection.');
    }
    if (r.status === 401 && !body && !recovered) {
      await auth.getWebToken(true);
      return api(endpoint, body, extraHeaders, true);
    }
    if (!r.ok)
      throw Error(
        r.status === 401 || r.status === 403
          ? 'Xbox authorization was rejected. Reconnect your Microsoft account. A device command was not replayed.'
          : 'Xbox service returned HTTP ' + r.status + '.',
      );
    const value = await r.json();
    if (
      value.status?.errorCode &&
      !['OK', '0', 'NoError', 'Success', 'None'].includes(String(value.status.errorCode))
    ) {
      const code = String(value.status.errorCode).slice(0, 80),
        error = Error(
          code === 'ErrorCallingWNS'
            ? 'Microsoft could not deliver the command to your Xbox (ErrorCallingWNS).'
            : 'Xbox reported ' + code + '.',
        );
      error.code = code;
      throw error;
    }
    return value;
  }
  const selected = () => {
    if (!state.consoleId) throw Error('Connect Xbox and select your Series X first.');
    return state.consoleId;
  };
  function apps() {
    return state.apps.map((a) => {
      const preference = state.preferences?.[a.id] || {},
        short = a.name
          .replace(/[®™]/g, '')
          .replace(/\s+(?:[-–]\s*)?Xbox\s+(?:Series\s+X\s*\|\s*S|One)\s*$/i, '')
          .trim();
      return {
        ...a,
        ...preference,
        aliases: [
          ...new Set([...(preference.aliases || []), ...(short !== a.name ? [short] : [])]),
        ],
      };
    });
  }
  function resolveApp(query) {
    const q = normalize(query);
    if (q === 'my usual game' || q === 'usual game') {
      const app = apps().find((a) => a.id === state.usualGame);
      if (!app) throw Error('Choose your usual game in the Xbox library first.');
      return app;
    }
    return require('./xbox-title-match.cjs').resolveTitle(apps(), query);
  }

  async function discover() {
    const result = await api('/lists/devices?queryCurrentDevice=false&includeStorageDevices=false');
    if (!Array.isArray(result.result)) throw Error('Xbox returned an unexpected console list.');
    consoles = result.result.map((c) => ({
      id: c.id,
      name: c.name,
      type: c.consoleType,
      power: c.powerState,
    }));
    if (state.consoleId && !consoles.some((c) => c.id === state.consoleId)) {
      state.consoleId = null;
      state.apps = [];
      state.usualGame = null;
      current = null;
      checkedAt = 0;
      save();
    }
    if (!state.consoleId && consoles.length === 1) {
      state.consoleId = consoles[0].id;
      save();
    }
    return consoles;
  }
  async function refresh(force = false) {
    if (refreshing) return refreshing;
    if (!force && checkedAt && now() - checkedAt < 10000) return current;
    const id = selected();
    refreshing = (async () => {
      try {
        const result = await api('/consoles/' + encodeURIComponent(id));
        if (id !== state.consoleId) throw Error('Console selection changed. Please refresh.');
        current = {
          power: result.powerState || 'unknown',
          playback: result.playbackState || 'unknown',
          aumid: result.focusAppAumid || null,
          remoteManagementEnabled: result.remoteManagementEnabled,
          consoleStreamingEnabled: result.consoleStreamingEnabled,
          digitalAssistantRemoteControlEnabled: result.digitalAssistantRemoteControlEnabled,
        };
        checkedAt = now();
        lastError = '';
        return current;
      } catch (e) {
        lastError = e.message;
        throw e;
      }
    })().finally(() => (refreshing = null));
    return refreshing;
  }
  async function library() {
    const id = selected();
    const result = await api('/lists/installedApps?deviceId=' + encodeURIComponent(id));
    if (!Array.isArray(result.result)) throw Error('Xbox returned an unexpected library.');
    if (id !== state.consoleId) throw Error('Console selection changed. Please refresh.');
    state.apps = result.result
      .filter((a) => a.oneStoreProductId && a.name)
      .map((a) => ({
        id: a.oneStoreProductId,
        titleId: a.titleId == null ? null : String(a.titleId),
        name: a.name,
        aumid: a.aumid || null,
        isGame: a.isGame === true || a.contentType === 'Game',
      }))
      .filter((a, i, all) => all.findIndex((b) => a.id === b.id) === i);
    presenceChecked = 0;
    save();
    return apps();
  }
  function edit({ id, aliases = [], favorite = false, usual = false }) {
    if (!state.apps.some((a) => a.id === id)) throw Error('Choose an installed Xbox title.');
    if (
      !Array.isArray(aliases) ||
      aliases.length > 10 ||
      aliases.some((a) => typeof a !== 'string' || a.length > 80)
    )
      throw Error('Use up to 10 aliases of 80 characters.');
    state.preferences ||= {};
    state.preferences[id] = {
      aliases: aliases.map((a) => a.trim()).filter(Boolean),
      favorite: favorite === true,
    };
    if (usual === true) state.usualGame = id;
    else if (state.usualGame === id) state.usualGame = null;
    save();
    return apps();
  }
  async function send(action, query, signal) {
    signal?.throwIfAborted();
    let type,
      command,
      parameters = [{}];
    if (SIMPLE[action]) [type, command] = SIMPLE[action];
    else if (action === 'button') {
      if (!KEYS.has(query)) throw Error('Unsupported Xbox button.');
      type = 'Shell';
      command = 'InjectKey';
      parameters = [{ keyType: query }];
    } else if (action === 'text') {
      if (typeof query !== 'string' || !query.trim() || query.length > 500)
        throw Error('Enter 1–500 characters.');
      type = 'Shell';
      command = 'InjectString';
      parameters = [{ replacementString: query }];
    } else if (action === 'launch') {
      const app = resolveApp(query);
      type = 'Shell';
      command = 'ActivateApplicationWithOneStoreProductId';
      parameters = [{ oneStoreProductId: app.id }];
    } else throw Error('Unsupported Xbox action.');
    const result = await api('/commands', {
      destination: 'Xbox',
      type,
      command,
      sessionId,
      sourceId: 'com.microsoft.smartglass',
      parameters,
      linkedXboxId: selected(),
    });
    signal?.throwIfAborted();
    checkedAt = 0;
    const resolved = action === 'launch' ? resolveApp(query) : null;
    return {
      message: resolved
        ? 'Xbox accepted launch request for ' +
          resolved.name +
          '.' +
          (resolved.launchNotice ? ' ' + resolved.launchNotice : '')
        : 'Xbox accepted ' +
          (action === 'button' ? query : action === 'text' ? 'text input' : action) +
          ' request.',
      ...(resolved
        ? {
            resolvedTitle: resolved.name,
            ...(resolved.launchNotice
              ? {
                  launchNotice: resolved.launchNotice,
                  requestedTitle: resolved.requestedTitle,
                  launchTarget: 'hub',
                }
              : {}),
          }
        : {}),
      accepted: true,
      operationId: result.opId || null,
    };
  }
  async function awake(signal, retry = true, expectedId = selected()) {
    if (selected() !== expectedId) throw Error('Xbox selection changed. Please ask again.');
    if (current?.remoteManagementEnabled === false)
      throw Error('Enable remote features on the Xbox before waking it.');
    signal?.throwIfAborted();
    try {
      // The cached/cloud On field can remain On after standby. Wake is idempotent:
      // verify the operation ID, then check fresh availability independently.
      const requested = await send('powerOn', '', signal),
        operationId = requested.operationId;
      if (!operationId)
        throw Object.assign(
          Error('Xbox did not return a wake operation to verify. This attempt has ended.'),
          { code: 'XBOX_WAKE_UNAVAILABLE' },
        );
      for (let i = 0; i < 18; i++) {
        signal?.throwIfAborted();
        if (i) await wait(3000);
        signal?.throwIfAborted();
        const response = await api('/opStatus', null, {
          'x-xbl-contract-version': '3',
          'x-xbl-opId': operationId,
          'x-xbl-deviceId': selected(),
        });
        signal?.throwIfAborted();
        const operation = response.opStatusList?.find(
          (row) => row.opId === operationId && row.command === 'WakeUp',
        );
        if (operation?.operationStatus === 'Succeeded' && operation.succeeded === true) {
          checkedAt = 0;
          for (let check = 0; check < 3; check++) {
            if (check) await wait(1500);
            signal?.throwIfAborted();
            if (selected() !== expectedId) throw Error('Console selection changed.');
            const status = await refresh(true).catch(() => null);
            signal?.throwIfAborted();
            if (status?.power === 'On')
              return { wakeTransport: 'cloud', wakeConfirmedBy: 'operation', ready: true };
            if (!status) break;
          }
          return { wakeTransport: 'cloud', wakeConfirmedBy: 'operation', ready: false };
        }
        if (
          operation &&
          ['Error', 'TimedOut', 'OffConsoleError'].includes(operation.operationStatus)
        ) {
          const error = Error(
            'Xbox wake operation failed (' +
              String(operation.xccsErrorCode || operation.operationStatus).slice(0, 80) +
              ').',
          );
          error.code =
            operation.xccsErrorCode === 'ErrorCallingWNS'
              ? 'ErrorCallingWNS'
              : 'XBOX_WAKE_UNAVAILABLE';
          throw error;
        }
      }
      throw Object.assign(
        Error(
          'Xbox wake did not complete within its verification window. This attempt has ended; a command already sent may still take effect.',
        ),
        { code: 'XBOX_WAKE_UNAVAILABLE' },
      );
    } catch (error) {
      signal?.throwIfAborted();
      if (error.code !== 'ErrorCallingWNS') throw error;
      const observed = await refresh(true).catch(() => current);
      signal?.throwIfAborted();
      if (observed?.digitalAssistantRemoteControlEnabled === false) {
        const e = Error(
          'Xbox wake delivery failed and the console reports digital-assistant control disabled. On the Xbox, open Settings > Devices & connections > Digital assistants and enable digital assistants, then retry. Remote Play is a separate permission.',
        );
        e.code = 'XBOX_ASSISTANT_CONTROL_DISABLED';
        throw e;
      }
      if (retry && observed?.remoteManagementEnabled !== false) {
        await wait(3500);
        signal?.throwIfAborted();
        return awake(signal, false, expectedId);
      }
      const e = Error(
        'Microsoft could not deliver the Xbox wake request (ErrorCallingWNS). Check the console network and Sleep settings. Wake it with the controller if offline.',
      );
      e.code = 'XBOX_WAKE_UNAVAILABLE';
      e.cause = error;
      throw e;
    }
  }
  async function presence() {
    if (now() - presenceChecked < 30000 && presenceChecked) return;
    const header = await auth.getWebToken();
    const r = await fetcher('https://userpresence.xboxlive.com/users/me?level=all', {
      redirect: 'error',
      headers: { Authorization: header, 'x-xbl-contract-version': '3' },
      signal: AbortSignal.timeout(10000),
    });
    if (!r.ok) throw Error('Xbox account activity is unavailable.');
    const data = await r.json();
    const candidates = (data.devices || [])
      .filter((d) => /^(Scarlett|XboxOne|XboxSeriesX|XboxSeriesS)$/i.test(d.type))
      .flatMap((d) =>
        (d.titles || [])
          .filter((t) => t.state === 'Active' && t.placement === 'Full')
          .map((t) => ({ ...t, deviceType: d.type })),
      );
    const match = data.state === 'Online' && candidates.length === 1 ? candidates[0] : null;
    const app = match && apps().find((a) => a.titleId === String(match.id));
    accountActivity = app
      ? {
          title: app.name,
          productId: app.id,
          source: 'Xbox account activity',
          deviceType: match.deviceType,
          checkedAt: now(),
        }
      : null;
    presenceChecked = now();
  }
  async function status(force = false) {
    const account = await auth.status();
    if (account.connected && state.consoleId)
      try {
        await refresh(force);
      } catch {}
    if (account.connected && current?.power === 'On' && !current.aumid)
      try {
        await presence();
      } catch {}
    else if (!account.connected || current?.power !== 'On') accountActivity = null;
    const app = apps().find((a) => a.aumid && a.aumid === current?.aumid);
    return {
      account,
      consoleId: state.consoleId,
      consoles,
      mapping: { tv: 'bottom', input: 'hdmi1' },
      console: current ? { ...current, title: app?.name || current.aumid || null } : null,
      accountActivity,
      checkedAt: checkedAt || null,
      error: lastError,
      apps: apps(),
      usualGame: state.usualGame,
    };
  }
  async function artwork(id) {
    if (!state.apps.some((a) => a.id === id)) throw Error('Choose an installed Xbox title.');
    if (artCache.has(id)) return { url: artCache.get(id) };
    const r = await fetcher(
      'https://displaycatalog.mp.microsoft.com/v7.0/products?bigIds=' +
        encodeURIComponent(id) +
        '&market=US&languages=en-US',
      { signal: AbortSignal.timeout(10000) },
    );
    if (!r.ok) return { url: null };
    const data = await r.json();
    const images = data.Products?.[0]?.LocalizedProperties?.[0]?.Images || [];
    const image = ['BoxArt', 'Poster', 'Tile', 'Logo']
      .map((p) => images.find((i) => i.ImagePurpose === p && i.Uri))
      .find(Boolean);
    let url = null;
    if (image) {
      const u = new URL(image.Uri.startsWith('//') ? 'https:' + image.Uri : image.Uri);
      if (
        u.protocol === 'https:' &&
        [
          'store-images.s-microsoft.com',
          'images-eds-ssl.xboxlive.com',
          'store-images.microsoft.com',
        ].includes(u.hostname)
      )
        url = u.href;
    }
    artCache.set(id, url);
    return { url };
  }
  return {
    status,
    discover,
    library,
    edit,
    send,
    awake,
    resolveApp,
    artwork,
    gameCatalog: () => require('./xbox-title-match.cjs').catalog(apps()),
    createGameResolver: () => require('./xbox-title-match.cjs').createGameResolver(apps),
    resolveGameRequest: (text) => require('./xbox-title-match.cjs').gameRequest(apps(), text),
    async preflight(signal) {
      signal?.throwIfAborted();
      selected();
      await auth.getWebToken();
      const state = await refresh(true);
      signal?.throwIfAborted();
      if (state?.remoteManagementEnabled === false)
        throw Error('Enable Xbox remote features on the console before using Stella.');
    },
    async select(id) {
      if (!consoles.some((c) => c.id === id)) await discover();
      if (!consoles.some((c) => c.id === id))
        throw Error('Choose a console linked to this Microsoft account.');
      if (id !== state.consoleId) {
        state.consoleId = id;
        state.apps = [];
        state.usualGame = null;
        current = null;
        checkedAt = 0;
        save();
      }
      return status(true);
    },
    async disconnect() {
      await auth.disconnect();
      state.consoleId = null;
      state.apps = [];
      state.usualGame = null;
      save();
      consoles = [];
      current = null;
      checkedAt = 0;
      lastError = '';
      return status();
    },
  };
}
module.exports = { createXbox, KEYS, normalize };
