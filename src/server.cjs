const hostConfig = require('./host-config.cjs').readHostConfig();
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { execFile } = require('node:child_process');
const operationContext = new (require('node:async_hooks').AsyncLocalStorage)();
const { createLifecycle } = require('./lifecycle.cjs');
const lifecycle = createLifecycle();
const auth = require('./chatgpt-auth.cjs').createAuth();
const xboxAuth = require('./xbox-auth.cjs').createXboxAuth();
const xbox = require('./xbox.cjs').createXbox({ auth: xboxAuth });
const { buildPlan, executePlan, findVideo } = require('./ai-controls.cjs');
const searchVideo = (query) => findVideo(query, { signal: operationContext.getStore()?.signal });
const liveInformation = require('./live-information.cjs').createLiveInformation({ auth });
const stellaPersonality = require('./stella-personality.cjs').createPersonality();
const stellaMemory = require('./stella-memory.cjs').createMemory();
const liveMemory = require('./stella-live-memory.cjs').createLiveMemory({ facts: stellaMemory });
stellaMemory.onForget(liveMemory.forget);
const stellaDiagnostics = require('./stella-diagnostics.cjs').createDiagnostics();
const music = require('./music.cjs').createMusic({
  credentialStore: require('./music-credentials.cjs').createMusicCredentials({
    stateDir: require('./storage.cjs').STATE,
  }),
  onEvent: (event) => activity.add({ source: 'music', tv: 'music', ...event }),
});
const musicRoute = require('./music-router.cjs').createMusicRouter({ music });
const knowledge = require('./stella-knowledge.cjs').createKnowledge({
  getRoutines: () => routines.list(),
  getConfig: () => {
    const g = geminiLive.status(),
      m = stellaMemory.list(),
      p = remoteAccess.status();
    return {
      music: (() => {
        const s = music.status();
        return {
          enabled: s.config.enabled,
          connected: s.ready,
          connection: s.connection,
          playerName: s.snapshot?.player.name || null,
          ducking: s.config.ducking,
          duckVolume: s.config.duckVolume,
          stopAfterCurrent: s.stopAfterCurrent,
        };
      })(),
      xboxGames: xbox.gameCatalog(),
      platform: process.platform,
      isPi: process.platform === 'linux' && process.env.STELLA_PI === '1',
      localSpeech: {
        engine: stellaVoice.status().engine,
        installed: stellaVoice.status().installed,
      },
      live: { model: g.model, voice: g.voice },
      memory: { enabled: m.enabled, count: m.entries.length, live: liveMemory.status() },
      phone: { enabled: p.enabled, listening: p.listening },
      tasks: liveTasks.status(),
      apps: Object.fromEntries(
        ['top', 'bottom'].map((tv) => {
          const c = catalog.list(tv);
          return [
            tv,
            {
              scannedAt: c.scannedAt,
              apps: c.apps
                .slice(0, 100)
                .map((a) => ({ name: a.name, aliases: a.aliases, favorite: a.favorite })),
            },
          ];
        }),
      ),
      timers: timers
        .list()
        .slice(0, 100)
        .map((t) => ({ tv: t.tv, dueAt: t.dueAt, state: t.state })),
      adSkipping: (() => {
        const a = adSkipper.status();
        return {
          screenCheckIntervalSeconds: a.intervalSeconds,
          tvs: Object.fromEntries(
            ['top', 'bottom'].map((tv) => [
              tv,
              {
                enabled: a.tvs[tv].enabled,
                pauseUntil: a.tvs[tv].pauseUntil,
                monitoring: a.tvs[tv].monitoring,
              },
            ]),
          ),
        };
      })(),
    };
  },
});
const stella = require('./stella.cjs').createStella({
  getRoutine: resolveRoutine,
  auth,
  getPersonality: stellaPersonality.get,
  memory: stellaMemory,
  diagnostics: stellaDiagnostics,
  knowledge,
  music,
  resolveGameRequest: xbox.resolveGameRequest,
  createGameResolver: xbox.createGameResolver,
});
const liveTasks = require('./live-task-queue.cjs').createLiveTaskQueue();
const liveToolJobs = require('./live-tool-jobs.cjs').createToolJobs();
const stellaVoice = require('./stella-voice.cjs').createVoice();
const geminiLive = require('./gemini-live.cjs').createGeminiLive({
  vaultFile: path.join(require('./storage.cjs').STATE, 'gemini-live-vault.json'),
  liveMemory,
  getMemoryEpoch: () => stellaMemory.forgetRevision() + ':' + liveMemory.epoch(),
  getKnowledge: () => knowledge.read('overview'),
  getPersonality: stellaPersonality.get,
  getRoutines: () => routines.list(),
  createCommands: (options) =>
    require('./live-controls.cjs').createLiveControls({
      ...options,
      resolveGameRequest: xbox.resolveGameRequest,
      createGameResolver: xbox.createGameResolver,
      information: liveInformation,
      music,
      knowledge,
      liveMemory,
      taskQueue: liveTasks,
      getPersonality: stellaPersonality.get,
      diagnostics: stellaDiagnostics,
      getRoutines: () => routines.list(),
      cancelOperations,
      clearConversation: (sessionId) => stella.cancel(sessionId, { clear: true }),
      recordCommand: stella.recordCommand,
      execute: executeLivePlan,
      flexible: flexibleLiveRequest,
      getStatus: async (tv, signal) => {
        signal.throwIfAborted();
        const result = await live.get();
        signal.throwIfAborted();
        return Object.fromEntries(
          Object.entries(result)
            .filter(([target]) => tv === 'both' || target === tv)
            .map(([target, state]) => [
              target,
              Object.fromEntries(
                ['connection', 'power', 'playback', 'volume', 'input', 'app', 'checkedAt', 'error']
                  .filter((k) => state[k] !== undefined)
                  .map((k) => [k, state[k]]),
              ),
            ]),
        );
      },
    }),
});
function executeLivePlan(plan, signal, meta) {
  return executeStellaPlan(
    plan,
    signal,
    Object.fromEntries(['top', 'bottom'].map((tv) => [tv, queue.version(tv)])),
    meta?.requestId,
    meta,
  );
}
function flexibleLiveRequest(input, signal, observer = {}) {
  const versions = Object.fromEntries(['top', 'bottom'].map((tv) => [tv, queue.version(tv)]));
  return stella.chat(input, {
    signal,
    onProgress: observer.onProgress,
    availableRoutines: routines.list().map((r) => r.name),
    execute: (plan, signal, meta) =>
      executeStellaPlan(plan, signal, versions, meta?.requestId, {
        ...observer,
        ...(meta?.onProgress ? { onProgress: meta.onProgress } : {}),
      }),
  });
}
process.once('exit', () => {
  stellaVoice.close();
  geminiLive.close();
  music.close();
});
for (const event of ['SIGINT', 'SIGTERM'])
  process.once(event, () => {
    stellaVoice.close();
    geminiLive.close();
    music.close();
    process.exit(0);
  });
let activePlans = 0;
const activity = require('./activity.cjs').createActivity();
const queue = require('./action-queue.cjs').createActionQueue();
const routines = require('./routines.cjs').createRoutines();
const visionTails = new Map();
function visionTask(tv, task) {
  const next = (visionTails.get(tv) || Promise.resolve()).then(task);
  const settled = next.catch(() => {});
  visionTails.set(tv, settled);
  settled.finally(() => {
    if (visionTails.get(tv) === settled) visionTails.delete(tv);
  });
  return next;
}

const adb = hostConfig.adb;
const TVs = hostConfig.tvs;
const keys = {
  up: 19,
  down: 20,
  left: 21,
  right: 22,
  select: 23,
  back: 4,
  home: 3,
  play: 126,
  pause: 127,
  volumeUp: 24,
  volumeDown: 25,
  mute: 164,
  powerOn: 224,
  powerDown: 223,
};
function run(args, timeout = 12000) {
  return new Promise((resolve, reject) => {
    const signal = operationContext.getStore()?.signal;
    try {
      signal?.throwIfAborted();
    } catch (e) {
      reject(e);
      return;
    }
    execFile(adb, args, { timeout, windowsHide: true }, (err, out, stderr) =>
      signal?.aborted
        ? reject(signal.reason)
        : err
          ? reject(new Error((stderr || out || err.message).trim()))
          : resolve(out.trim()),
    );
  });
}
run.binary = require('./adb-binary.cjs').createBinaryRunner({
  adb,
  getSignal: () => operationContext.getStore()?.signal,
});
const connections = require('./connections.cjs').createConnections({
  run,
  tvs: TVs,
  activity,
  onEvent: (event) =>
    stellaDiagnostics.event(operationContext.getStore()?.requestId, 'connection', event),
});
const recommendations = require('./recommendations.cjs').createRecommendations(run, TVs, {
  remoteStatus: (tv) => youtubeAdRemote.status(tv),
  onEvent: (tv, event) => {
    const requestId = operationContext.getStore()?.requestId;
    activity.add({ tv, action: 'youtubeSession', source: 'youtube-session', requestId, ...event });
    stellaDiagnostics.event(requestId, event.stage || 'youtube_session', { tv, ...event });
  },
});
const youtubeSearch = require('./youtube-search.cjs').createYouTubeSearch({
  run,
  tvs: TVs,
  open: (tv) => recommendations.open(tv),
  home: (tv) => recommendations.act(tv),
  ensureProfile: (tv) => recommendations.ensureProfile(tv),
  readScreen: recommendations.readScreen,
});
const qualityControl = require('./youtube-quality.cjs').createQualityControl({
  run,
  tvs: TVs,
  readScreen: recommendations.readScreen,
});
const youtubeAdRemote = require('./youtube-ad-remote.cjs').createYouTubeAdRemote({ tvs: TVs });
const adSkipper = require('./ad-skip.cjs').createAdSkipper({
  adb,
  tvs: TVs,
  run,
  queue,
  directRemote: youtubeAdRemote,
  playbackReader: require('./ad-playback.cjs').createAdPlaybackReader(run),
  onEvent: (event) => activity.add(event),
  canCheck: () => hostConfig.alwaysOn || lifecycle.dashboardOpen(),
});
const castSelector = require('./cast-selector.cjs').createCastSelector();
const mirroring = require('./mirroring.cjs').createMirroring(run, TVs.bottom, {
  cast: () => castSelector.open(),
});
const topMirroring = require('./mirroring-top.cjs').createTopMirroring(run, TVs.top, {
  cast: () => castSelector.open(),
});
const volumeControl = require('./volume.cjs').createVolumeControl(run, TVs);
const powerControl = require('./power.cjs').createPowerControl(run, TVs, {
  onEvent: (event) =>
    stellaDiagnostics.event(operationContext.getStore()?.requestId, event.stage, event),
});
const savedBin = require('./saved-bin.cjs').createSavedBin({ run, tvs: TVs });
const inputControl = require('./inputs.cjs').createInputControl(run, TVs);
const catalog = require('./app-catalog.cjs').createAppCatalog({ run, tvs: TVs });
const appControl = require('./apps.cjs').createAppControl(run, TVs, { catalog });
const live = require('./live-status.cjs').createLiveStatus({
  run,
  tvs: TVs,
  queue,
  catalog,
  adSkipper,
  activity,
  connections,
});
const { recoveryFor } = require('./command-results.cjs');
const commandResults = require('./command-results.cjs').createCommandResults({ run, tvs: TVs });
const remoteAccess = require('./remote-access.cjs').createRemoteAccess();
const timers = require('./sleep-timers.cjs').createSleepTimers({ command, activity });
async function command(
  tv,
  action,
  url,
  value,
  {
    source = 'command',
    reserved = false,
    requestId = operationContext.getStore()?.requestId,
    expectedVideo,
    externalSignal,
    onSend,
  } = {},
) {
  externalSignal?.throwIfAborted();
  operationContext.getStore()?.signal?.throwIfAborted();
  if (action === 'sleepSet') return { ...timers.schedule(tv, value), confirmation: 'confirmed' };
  if (action === 'sleepCancel') return { ...timers.cancel(tv), confirmation: 'confirmed' };
  if (['adPause', 'adResume', 'adEnable', 'adDisable'].includes(action)) {
    adSkipper.configure({
      tv,
      ...(action === 'adPause'
        ? { pauseMinutes: value }
        : action === 'adResume'
          ? { resume: true }
          : { enabled: action === 'adEnable' }),
    });
    return {
      confirmation: 'confirmed',
      message:
        action === 'adPause'
          ? 'Ad skipping paused for ' + value + ' minutes.'
          : action === 'adDisable'
            ? 'Ad skipping disabled.'
            : 'Ad skipping enabled.',
    };
  }
  adSkipper.manual(tv);
  const perform = async () => {
    activity.add({
      tv,
      action,
      source,
      requestId,
      outcome: 'started',
      message:
        'Started ' + action + (url && ['appOpen', 'inputSet'].includes(action) ? ': ' + url : ''),
    });
    try {
      operationContext.getStore()?.signal?.throwIfAborted();
      const previous = await commandResults.before(tv, action);
      const task = () => {
        stellaDiagnostics.event(requestId, 'command_sent', { tv, action });
        return rawCommand(tv, action, url, value, expectedVideo);
      };
      const detail = await ([
        'youtubeSearch',
        'youtube',
        'video',
        'recommendedHome',
        'recommendedPlay',
        'savedSave',
        'savedRandom',
        'qualityMax',
        'mirrorStart',
        'mirrorStop',
      ].includes(action)
        ? visionTask(tv, task)
        : task());
      operationContext.getStore()?.signal?.throwIfAborted();
      const result = await commandResults.verify(tv, action, detail, previous);
      stellaDiagnostics.event(requestId, 'command_result', {
        result: { tv, action, ok: true, ...result },
      });
      activity.add({
        tv,
        action,
        source,
        requestId,
        outcome: result.confirmation,
        message: result.message,
      });
      live.invalidate();
      return result;
    } catch (e) {
      const error = operationContext.getStore()?.signal?.aborted
        ? operationContext.getStore().signal.reason
        : e;
      stellaDiagnostics.event(requestId, 'command_failed', { tv, action, error: error.message });
      activity.add({
        tv,
        action,
        source,
        requestId,
        outcome: error.name === 'AbortError' ? 'canceled' : 'failed',
        message: error.message,
      });
      throw error;
    } finally {
      adSkipper.manual(tv);
    }
  };
  const resource = action.startsWith('xbox') ? 'xbox' : tv,
    parent = externalSignal || operationContext.getStore()?.signal;
  return reserved
    ? perform()
    : queue.run(
        resource,
        (signal) =>
          operationContext.run(
            { signal: parent ? AbortSignal.any([parent, signal]) : signal, requestId, onSend },
            perform,
          ),
        { label: action, kind: 'command', signal: parent },
      );
}
async function rawCommand(tv, action, url, value, expectedVideo) {
  const serial = TVs[tv];
  if (!serial) throw Error('Unknown TV');
  if (action.startsWith('xbox')) {
    if (tv !== 'bottom') throw Error('The Series X is connected to Bottom TV, HDMI 1.');
    const signal = operationContext.getStore()?.signal;
    if (action === 'xboxLaunch') xbox.resolveApp(url);
    await xbox.preflight(signal);
    if (action === 'xboxPowerOn') {
      const detail = await xbox.awake(signal);
      return {
        ...detail,
        message: detail.ready
          ? 'Xbox wake confirmed and the console reports On.'
          : 'Xbox accepted the wake command, but readiness is unverified.',
      };
    }
    if (action === 'xboxLaunch') {
      const [wake] = await Promise.all([
        xbox.awake(signal),
        command('bottom', 'powerOn', undefined, undefined, {
          source: 'Xbox preparation',
          externalSignal: signal,
        }),
      ]);
      signal?.throwIfAborted();
      if (!wake.ready) throw Error('Xbox readiness was not confirmed. The game was not launched.');
      await command('bottom', 'inputSet', 'hdmi1', undefined, {
        source: 'Xbox preparation',
        externalSignal: signal,
      });
      return xbox.send('launch', url, signal);
    }
    const map = {
      xboxPowerDown: 'powerDown',
      xboxButton: 'button',
      xboxHome: 'home',
      xboxBack: 'back',
      xboxPlay: 'play',
      xboxPause: 'pause',
      xboxText: 'text',
    };
    if (!map[action]) throw Error('Unsupported Xbox action.');
    return xbox.send(map[action], url, signal);
  }
  if (action === 'reconnect') {
    await connections.ensure(tv, { force: true });
    return { message: 'TV control connection verified.' };
  }
  if (action === 'powerOn')
    return powerControl.ensureAwake(tv, { signal: operationContext.getStore()?.signal });
  await connections.ensure(tv);
  if (action === 'appOpen') return appControl.open(tv, url);
  if (action === 'inputSet')
    return inputControl.set(tv, String(url || ''), { signal: operationContext.getStore()?.signal });
  if (action === 'qualityMax') return qualityControl.max(tv);
  if (action === 'savedSave') return savedBin.save(tv);
  if (action === 'savedRandom') {
    const video = savedBin.random(url || ''),
      detail = await rawCommand(tv, 'video', video.url, undefined, video);
    savedBin.markPlayed(video.id);
    return { ...detail, message: 'Playing from your saved bin: ' + video.title };
  }
  if (action === 'recommendedPlay') return recommendations.act(tv, String(url || ''));
  if (action === 'recommendedHome') return recommendations.act(tv);
  if (action === 'volumeSet') return volumeControl.set(tv, value);
  if (action === 'volumeAdjust') {
    if (!Number.isInteger(value) || value === 0 || Math.abs(value) > 10)
      throw Error('Adjust volume by 1–10 steps.');
    const current = await volumeControl.get(tv);
    return volumeControl.set(
      tv,
      Math.max(current.min, Math.min(current.max, current.value + value)),
    );
  }
  if (action === 'mirrorStart') return tv === 'top' ? topMirroring.start() : mirroring.start(tv);
  if (action === 'mirrorStop') return tv === 'top' ? topMirroring.stop() : mirroring.stop();
  if (Object.hasOwn(keys, action)) {
    operationContext.getStore()?.signal?.throwIfAborted();
    operationContext.getStore()?.onSend?.();
    return run(['-s', serial, 'shell', 'input', 'keyevent', String(keys[action])]);
  }
  if (action === 'youtube') return recommendations.open(tv);
  if (action === 'youtubeSearch')
    return youtubeSearch.search(tv, url, { signal: operationContext.getStore()?.signal });
  if (action === 'video') {
    const u = new URL(url);
    let id;
    if (u.protocol !== 'https:') throw Error('Use an HTTPS YouTube link');
    if (['youtube.com', 'www.youtube.com', 'm.youtube.com'].includes(u.hostname))
      id =
        u.searchParams.get('v') ||
        (u.pathname.startsWith('/shorts/') ? u.pathname.split('/')[2] : null);
    if (u.hostname === 'youtu.be') id = u.pathname.slice(1);
    if (!/^[A-Za-z0-9_-]{11}$/.test(id || '')) throw Error('Paste a YouTube video link');
    return recommendations.playVideo(tv, id, expectedVideo);
  }
  throw Error('Unsupported action');
}
function resolveRoutine(id) {
  const routine = routines.get(id);
  if (routine.steps.some((s) => s.action === 'savedRandom') && !savedBin.list().length)
    throw Error('Your saved bin is empty. Save a video first.');
  return routine;
}
async function runRoutine(
  id,
  {
    externalSignal,
    requestId = operationContext.getStore()?.requestId,
    onPlan,
    onProgress,
    onStage,
  } = {},
) {
  const signal = externalSignal || new AbortController().signal;
  signal.throwIfAborted();
  const routine = resolveRoutine(id);
  activity.add({ action: 'routine', source: 'routine', outcome: 'started', message: routine.name });
  const plan = require('./routines.cjs').routinePlan(routine);
  onPlan?.(plan);
  activePlans++;
  try {
    const targets = [...new Set(plan.steps.flatMap(require('./plan-scheduler.cjs').resources))];
    const result = await queue.track(
      targets,
      (inner) =>
        operationContext.run({ signal: AbortSignal.any([signal, inner]), requestId }, () =>
          executePlan(
            plan,
            (tv, a, u, v, expectedVideo) =>
              command(tv, a, u, v, { source: 'routine: ' + routine.name, expectedVideo }),
            searchVideo,
            { signal: AbortSignal.any([signal, inner]), onProgress },
          ),
        ),
      { kind: 'plan', label: routine.name, signal },
    );
    const ok = result.results.every((r) => r.ok);
    result.message = ok
      ? routine.name + ' requests finished.'
      : routine.name + ' finished with failures; dependent steps were not run.';
    activity.add({
      action: 'routine',
      source: 'routine',
      outcome: result.canceled ? 'canceled' : ok ? 'completed' : 'failed',
      message: result.message,
    });
    return result;
  } finally {
    activePlans--;
  }
}
function cancelOperations(tv, scope = 'all', kind) {
  const count = queue.cancel(tv, scope, kind);
  activity.add({
    tv,
    action: 'cancel',
    outcome: 'requested',
    message:
      'Cancellation requested for ' +
      count +
      ' operation(s). Commands already sent remain in effect.',
  });
  return {
    message: count
      ? 'Stopping ' + count + ' operation(s). Commands already sent remain in effect.'
      : 'No matching operations to stop.',
    count,
  };
}
const featuresRoute = require('./features-router.cjs').createFeaturesRouter({
  activity,
  queue,
  catalog,
  live,
  routines,
  runRoutine,
  timers,
  savedBin,
  command,
  cancelOperations,
});
async function xboxPreflight(steps, signal) {
  if (steps.some((s) => s.action.startsWith('xbox'))) {
    await xbox.preflight(signal);
    for (const s of steps) if (s.action === 'xboxLaunch') xbox.resolveApp(s.query);
  }
}
async function preflightPlan(steps, signal, requestId, onStage) {
  const localOnly = new Set([
    'sleepSet',
    'sleepCancel',
    'adPause',
    'adResume',
    'adEnable',
    'adDisable',
    'routineRun',
  ]);
  const wakeTargets = new Set(
    steps
      .filter(
        (s) => s.action === 'powerOn' || s.action === 'xboxPowerOn' || s.action === 'xboxLaunch',
      )
      .flatMap((s) => (s.tv === 'both' ? ['top', 'bottom'] : [s.tv])),
  );
  const targets = steps
    .filter((s) => !localOnly.has(s.action) && !s.action.startsWith('xbox'))
    .flatMap((s) => (s.tv === 'both' ? ['top', 'bottom'] : [s.tv]))
    .filter((tv) => !wakeTargets.has(tv));
  await connections.preflight(targets, {
    signal,
    onProgress: (progress) => {
      stellaDiagnostics.event(requestId, 'connection_check', progress);
      onStage?.(progress);
    },
  });
}
async function executeStellaPlan(plan, externalSignal, versions, requestId, observer = {}) {
  const signal = externalSignal || new AbortController().signal;
  signal.throwIfAborted();
  const targets = [...new Set(plan.steps.flatMap(require('./plan-scheduler.cjs').resources))];
  if (targets.some((tv) => versions[tv] !== undefined && queue.version(tv) !== versions[tv]))
    return { canceled: true, message: 'Request canceled before device execution.', results: [] };
  if (plan.steps[0]?.action === 'routineRun')
    return runRoutine(plan.steps[0].query, { externalSignal: signal, requestId, ...observer });
  observer.onPlan?.(plan);
  activePlans++;
  try {
    return await queue.track(
      targets,
      (inner) =>
        operationContext.run({ signal: AbortSignal.any([signal, inner]), requestId }, () =>
          executePlan(
            plan,
            (tv, a, u, v, expectedVideo) =>
              command(tv, a, u, v, { source: 'Stella', expectedVideo }),
            searchVideo,
            { signal: AbortSignal.any([signal, inner]), onProgress: observer.onProgress },
          ),
        ),
      { kind: 'plan', label: 'Stella device request', signal },
    );
  } finally {
    activePlans--;
  }
}
const xboxRoute = require('./xbox-router.cjs').createXboxRouter({ xbox, xboxAuth, queue });
const xboxSeed = path.join(require('./storage.cjs').STATE, 'xbox-routines.seeded');
if (!fs.existsSync(xboxSeed)) {
  for (const [name, steps] of [
    [
      'Start gaming',
      [
        { tv: 'bottom', action: 'xboxPowerOn', count: 1, query: '' },
        { tv: 'bottom', action: 'inputSet', count: 1, query: 'hdmi1' },
      ],
    ],
    ['Gaming break', [{ tv: 'bottom', action: 'volumeSet', count: 1, query: '0' }]],
    ['Done gaming', [{ tv: 'bottom', action: 'xboxPowerDown', count: 1, query: '' }]],
  ])
    if (!routines.list().some((r) => r.name.toLowerCase() === name.toLowerCase()))
      routines.save({ name, steps });
  fs.mkdirSync(path.dirname(xboxSeed), { recursive: true });
  fs.writeFileSync(xboxSeed, '1');
}
setInterval(
  () => timers.tick().catch((e) => console.error('Sleep timer:', e.message)),
  1000,
).unref();
const server = http.createServer(async (req, res) => {
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
  res.setHeader(
    'Content-Security-Policy',
    "frame-ancestors 'none'; base-uri 'none'; object-src 'none'; form-action 'self'",
  );
  res.setHeader('Cache-Control', 'no-store');
  const json = (code, data) => {
    res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify(data));
  };
  const site = req.headers['sec-fetch-site'];
  const isApi = req.url.startsWith('/api/');
  if (
    req.headers.host !== 'localhost:8765' ||
    (isApi && site && !['same-origin', 'none'].includes(site)) ||
    (isApi && req.headers.origin && req.headers.origin !== 'http://localhost:8765') ||
    (req.method === 'POST' && req.headers.origin !== 'http://localhost:8765')
  ) {
    json(403, { error: 'Local access only' });
    return;
  }
  try {
    if (
      req.method === 'GET' &&
      [
        '/focus-dashboard.js',
        '/focus-dashboard.css',
        '/pi-dashboard-ui.js',
        '/command-ui.js',
        '/voice-context.js',
        '/remote-access-ui.js',
        '/experience.css',
        '/stella-ui.js',
        '/stella-speech.js',
        '/stella-results.js',
        '/stella-memory-ui.js',
        '/stella-stream.js',
        '/stella-live.js',
        '/stella-live-ui.js',
        '/stella-live-capture.js',
        '/music-ui.js',
        '/music-commands.js',
        '/stella-status-ui.js',
        '/stella-debug-view.js',
      ].includes(req.url)
    ) {
      res.writeHead(200, {
        'Content-Type': req.url.endsWith('.css')
          ? 'text/css; charset=utf-8'
          : 'text/javascript; charset=utf-8',
        'Cache-Control': 'no-store',
      });
      res.end(fs.readFileSync(path.join(__dirname, req.url.slice(1))));
      return;
    }
    if (req.method === 'GET' && req.url === '/api/runtime') {
      json(200, {
        platform: process.platform,
        isPi: process.platform === 'linux' && process.env.STELLA_PI === '1',
        uptimeSeconds: Math.floor(process.uptime()),
        audioOnHost: process.platform === 'linux',
        taskScheduling: 'concurrent',
        adSkippingIndependent: true,
      });
      return;
    }
    if (req.method === 'GET' && req.url === '/api/stella') {
      json(200, stella.status());
      return;
    }
    if (req.method === 'GET' && req.url === '/api/stella/speech') {
      json(200, stellaVoice.status());
      return;
    }
    if (req.method === 'GET' && req.url === '/api/stella/knowledge') {
      json(200, knowledge.read('overview'));
      return;
    }
    if (req.method === 'GET' && req.url === '/api/stella/activity') {
      json(200, { ...stellaDiagnostics.status(), tasks: liveTasks.status() });
      return;
    }
    if (req.method === 'GET' && req.url === '/api/stella/live/tasks') {
      json(200, liveTasks.status());
      return;
    }
    if (req.method === 'GET' && req.url === '/api/stella/live/memory') {
      json(200, liveMemory.list());
      return;
    }
    if (req.method === 'GET' && req.url === '/api/stella/live') {
      json(200, geminiLive.status());
      return;
    }
    if (req.method === 'GET' && req.url === '/api/stella/personality') {
      json(200, { personality: stellaPersonality.get() });
      return;
    }
    if (req.method === 'GET' && req.url === '/api/stella/memory') {
      json(200, stellaMemory.list());
      return;
    }
    if (
      req.method === 'GET' &&
      ['/api/stella/diagnostics', '/api/stella/diagnostics/export'].includes(req.url)
    ) {
      const data = stellaDiagnostics.list(),
        events = activity.list({ limit: 1000 }),
        snapshot = {
          ...data,
          entries: data.entries.map((e) => ({
            ...e,
            activity: require('./stella-diagnostics.cjs').sanitize(
              events.filter((a) => a.requestId === e.id).slice(0, 40),
            ),
          })),
        };
      if (req.url.endsWith('/export')) {
        res.writeHead(200, {
          'Content-Type': 'application/json',
          'Content-Disposition': 'attachment; filename="stella-debug-history.json"',
          'Cache-Control': 'no-store',
        });
        res.end(JSON.stringify({ exportedAt: new Date().toISOString(), ...snapshot }, null, 2));
      } else json(200, snapshot);
      return;
    }
    if (req.url.startsWith('/api/stella/')) {
      if (req.method !== 'POST') {
        json(405, { error: 'Use POST' });
        return;
      }
      if (!['http://localhost:8765'].includes(req.headers.origin)) {
        json(403, { error: 'Invalid origin' });
        return;
      }
      req.setEncoding('utf8');
      const bodyLimit = [
        '/api/stella/live/end',
        '/api/stella/live/memory/turn',
        '/api/stella/live/tools',
        '/api/stella/live/tools/submit',
      ].includes(req.url)
        ? 14000
        : 6000;
      let body = '';
      for await (const chunk of req) {
        body += chunk;
        if (body.length > bodyLimit) throw Error('Request too large');
      }
      const input = JSON.parse(body || '{}');
      if (req.url === '/api/stella/live/config') {
        json(
          200,
          input.operation === 'forget'
            ? geminiLive.disconnect()
            : await geminiLive.configure(input),
        );
        return;
      }
      if (req.url === '/api/stella/live/session') {
        const abort = new AbortController(),
          cancel = () => {
            if (!res.writableEnded) abort.abort();
          };
        res.once('close', cancel);
        try {
          const session = await geminiLive.session({
            signal: abort.signal,
            controls: input.controls,
          });
          if (!abort.signal.aborted) json(200, { ...session, taskProtocol: 1 });
        } finally {
          res.off('close', cancel);
        }
        return;
      }
      if (req.url === '/api/stella/live/tasks/stop') {
        if (typeof input.id === 'string')
          geminiLive.cancelTools({ id: input.id, all: true, reason: 'explicit_stop' });
        json(200, liveTasks.stop());
        return;
      }
      if (req.url === '/api/stella/live/tools/cancel') {
        const result = geminiLive.cancelTools(input);
        if (input.all === true && input.reason === 'explicit_stop') liveTasks.stop();
        json(200, result);
        return;
      }
      if (req.url === '/api/stella/live/tools/submit') {
        if (input.call?.name !== 'command_center_request')
          throw Error('Only device tasks use background submission.');
        json(
          202,
          liveToolJobs.submit(input, (value) => geminiLive.tool(value)),
        );
        return;
      }
      if (req.url === '/api/stella/live/tools/result') {
        json(200, liveToolJobs.status(input.taskId));
        return;
      }
      if (req.url === '/api/stella/live/tools') {
        const abort = new AbortController(),
          cancel = () => {
            if (!res.writableEnded)
              abort.abort(new DOMException('Live command connection closed.', 'AbortError'));
          };
        res.once('close', cancel);
        try {
          const result = await geminiLive.tool(input, { signal: abort.signal });
          if (!abort.signal.aborted) json(200, result);
        } finally {
          res.off('close', cancel);
        }
        return;
      }
      if (req.url === '/api/stella/live/memory/turn') {
        json(200, geminiLive.recordTurn(input));
        return;
      }
      if (req.url === '/api/stella/live/memory') {
        if (input.operation === 'configure') json(200, liveMemory.configure(input.enabled));
        else if (input.operation === 'remove') json(200, liveMemory.remove(input.id));
        else if (input.operation === 'clear') json(200, liveMemory.clear());
        else throw Error('Choose configure, remove or clear.');
        return;
      }
      if (req.url === '/api/stella/live/heartbeat') {
        json(200, geminiLive.heartbeat(input.id));
        return;
      }
      if (req.url === '/api/stella/live/end') {
        json(
          200,
          geminiLive.end(input.id, input.metrics, input.lastTurn, input.admissionGrace === true),
        );
        return;
      }
      if (req.url === '/api/stella/speech/warm') {
        json(200, stellaVoice.warm());
        return;
      }
      if (req.url === '/api/stella/speech') {
        const abort = new AbortController(),
          cancel = () => {
            if (!res.writableEnded) abort.abort();
          };
        res.once('close', cancel);
        try {
          const speech = await stellaVoice.synthesize(input, { signal: abort.signal });
          if (!abort.signal.aborted) {
            res.writeHead(200, {
              'Content-Type': 'audio/wav',
              'Content-Length': speech.audio.length,
              'Cache-Control': 'no-store',
              'X-Content-Type-Options': 'nosniff',
              'X-Stella-Voice': speech.voice,
              'X-Generation-Ms': String(speech.generationMs),
            });
            res.end(speech.audio);
          }
        } finally {
          res.off('close', cancel);
        }
        return;
      }
      if (req.url === '/api/stella/memory') {
        if (input.operation === 'save') {
          const item = stellaMemory.save(input.item);
          stella.syncMemory();
          json(200, { ...stellaMemory.list(), item });
          return;
        }
        if (input.operation === 'remove') stellaMemory.remove(input.id);
        else if (input.operation === 'clear') stellaMemory.clear();
        else if (input.operation === 'configure') stellaMemory.configure(input.enabled);
        else throw Error('Choose save, remove, clear or configure.');
        stella.syncMemory();
        json(200, stellaMemory.list());
        return;
      }
      if (req.url === '/api/stella/diagnostics') {
        if (input.operation !== 'clear') throw Error('Choose clear.');
        json(200, stellaDiagnostics.clear());
        return;
      }
      if (req.url === '/api/stella/personality') {
        json(200, {
          personality: stellaPersonality.update(input),
          message: 'Stella’s personality saved.',
        });
        return;
      }
      if (req.url === '/api/stella/clear' || req.url === '/api/stella/cancel') {
        json(200, stella.cancel(input.sessionId, { clear: req.url.endsWith('/clear') }));
        return;
      }
      if (req.url === '/api/stella/chat' || req.url === '/api/stella/chat/stream') {
        const versions = Object.fromEntries(Object.keys(TVs).map((tv) => [tv, queue.version(tv)]));
        const options = {
          availableRoutines: routines.list().map((r) => r.name),
          execute: (plan, signal, meta) =>
            executeStellaPlan(plan, signal, versions, meta?.requestId, meta),
        };
        if (req.url.endsWith('/stream')) {
          const abort = new AbortController(),
            cancel = () => {
              if (!res.writableEnded)
                abort.abort(new DOMException('Reply connection closed.', 'AbortError'));
            };
          res.once('close', cancel);
          res.writeHead(200, {
            'Content-Type': 'application/x-ndjson; charset=utf-8',
            'Cache-Control': 'no-store',
            'X-Content-Type-Options': 'nosniff',
            'X-Accel-Buffering': 'no',
          });
          res.flushHeaders();
          const send = (event) => {
              if (!abort.signal.aborted && !res.destroyed) res.write(JSON.stringify(event) + '\n');
            },
            heartbeat = setInterval(() => send({ type: 'ping' }), 10000);
          heartbeat.unref();
          stellaVoice.warm();
          try {
            const data = await stella.chat(input, {
              ...options,
              signal: abort.signal,
              onText: (text) => send({ type: 'text', text }),
            });
            send({ type: 'result', data });
          } catch (e) {
            send({ type: 'error', error: e.message });
          } finally {
            clearInterval(heartbeat);
            res.off('close', cancel);
            if (!res.destroyed) res.end();
          }
          return;
        }
        json(200, await stella.chat(input, options));
        return;
      }
      json(404, { error: 'Unknown Stella request' });
      return;
    }
    if (req.url === '/api/remote-access/profile' && req.method === 'GET') {
      const profile = remoteAccess.profile();
      res.writeHead(200, {
        'Content-Type': 'application/x-apple-aspen-config',
        'Content-Disposition': 'attachment; filename="Command-Center-iPhone.mobileconfig"',
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
      });
      res.end(profile);
      return;
    }
    if (req.url === '/api/remote-access') {
      if (req.method === 'GET') {
        json(200, remoteAccess.status());
        return;
      }
      if (req.method !== 'POST' || !['http://localhost:8765'].includes(req.headers.origin)) {
        json(403, { error: 'Local access only' });
        return;
      }
      let body = '';
      for await (const chunk of req) {
        body += chunk;
        if (body.length > 1024) throw Error('Request too large');
      }
      const input = JSON.parse(body || '{}');
      if (input.operation === 'pair')
        json(200, { ...remoteAccess.status(), ...remoteAccess.newPin() });
      else if (input.operation === 'revoke') {
        remoteAccess.revoke(input.id);
        json(200, remoteAccess.status());
      } else if (input.operation === 'enable') {
        await remoteAccess.enable();
        json(200, remoteAccess.status());
      } else if (input.operation === 'disable') {
        await remoteAccess.disable();
        json(200, remoteAccess.status());
      } else throw Error('Choose pair, revoke, enable or disable.');
      return;
    }
    if (req.method === 'POST' && req.url === '/api/verify') {
      if (!['http://localhost:8765'].includes(req.headers.origin)) {
        json(403, { error: 'Invalid origin' });
        return;
      }
      let body = '';
      for await (const chunk of req) {
        body += chunk;
        if (body.length > 512) throw Error('Request too large');
      }
      const { tv, action } = JSON.parse(body);
      if (
        !Object.hasOwn(TVs, tv) ||
        !['home', 'play', 'pause', 'powerOn', 'powerDown', 'youtube'].includes(action)
      )
        throw Error('This action cannot be checked without sending another command.');
      const detail = await queue.run(tv, () => commandResults.verify(tv, action), {
        kind: 'status',
        label: 'Check command result',
        cancelable: false,
      });
      json(200, { results: [{ tv, action, ok: true, ...detail }] });
      return;
    }
    if (await musicRoute(req, res, json)) return;
    if (await xboxRoute(req, res, json)) return;
    if (await featuresRoute(req, res, json)) return;
    if (req.method === 'GET' && req.url === '/input-ui.js') {
      res.writeHead(200, {
        'Content-Type': 'text/javascript; charset=utf-8',
        'Cache-Control': 'no-store',
      });
      res.end(fs.readFileSync(path.join(__dirname, 'input-ui.js')));
      return;
    }
    if (req.method === 'GET' && req.url === '/api/saved-bin') {
      json(200, { videos: savedBin.list() });
      return;
    }
    if (req.method === 'GET' && req.url === '/saved-bin-ui.js') {
      res.writeHead(200, {
        'Content-Type': 'text/javascript; charset=utf-8',
        'Cache-Control': 'no-store',
      });
      res.end(fs.readFileSync(path.join(__dirname, 'saved-bin-ui.js')));
      return;
    }
    if (req.method === 'GET' && req.url === '/api/ad-skip') {
      json(200, adSkipper.status());
      return;
    }
    if (req.method === 'POST' && req.url === '/api/ad-skip') {
      if (!['http://localhost:8765'].includes(req.headers.origin)) {
        json(403, { error: 'Invalid origin' });
        return;
      }
      let body = '';
      for await (const chunk of req) {
        body += chunk;
        if (body.length > 128) throw Error('Request too large');
      }
      json(200, adSkipper.configure(JSON.parse(body)));
      return;
    }
    if (req.method === 'GET' && req.url === '/ad-skip-ui.js') {
      res.writeHead(200, {
        'Content-Type': 'text/javascript; charset=utf-8',
        'Cache-Control': 'no-store',
      });
      res.end(fs.readFileSync(path.join(__dirname, 'ad-skip-ui.js')));
      return;
    }
    if (req.method === 'POST' && req.url === '/api/ai/command') {
      if (!['http://localhost:8765'].includes(req.headers.origin)) {
        json(403, { error: 'Invalid origin' });
        return;
      }
      let body = '';
      for await (const chunk of req) {
        body += chunk;
        if (body.length > 4096) throw Error('Request too large');
      }
      const input = JSON.parse(body),
        versions = Object.fromEntries(Object.keys(TVs).map((tv) => [tv, queue.version(tv)]));
      const plan = require('./plan-scheduler.cjs').withExecutionOrder(
        await buildPlan(auth, { ...input, availableRoutines: routines.list().map((r) => r.name) }),
        input.text,
      );
      if (input.preview === true) {
        json(200, { preview: true, plan });
        return;
      }
      const result = await executeStellaPlan(plan, new AbortController().signal, versions);
      json(200, { plan, ...result });
      return;
    }
    const requestUrl = new URL(req.url, 'http://localhost:8765');
    if (req.method === 'GET' && requestUrl.pathname === '/auth/open') {
      await auth.open(requestUrl, res);
      return;
    }
    if (req.method === 'GET' && requestUrl.pathname === '/auth/callback') {
      try {
        await auth.callback(requestUrl, req);
      } catch (e) {
        auth.setError(e.message);
      }
      res.writeHead(303, {
        Location: 'http://localhost:8765/',
        'Set-Cookie': 'cc-auth=; HttpOnly; SameSite=Lax; Path=/auth; Max-Age=0',
        'Cache-Control': 'no-store',
        'Referrer-Policy': 'no-referrer',
      });
      res.end();
      return;
    }
    if (req.method === 'GET' && req.url === '/auth-ui.js') {
      res.writeHead(200, {
        'Content-Type': 'text/javascript; charset=utf-8',
        'Cache-Control': 'no-store',
      });
      res.end(fs.readFileSync(path.join(__dirname, 'auth-ui.js')));
      return;
    }
    if (req.method === 'GET' && req.url === '/api/auth/status') {
      json(200, await auth.status());
      return;
    }
    if (req.method === 'POST' && requestUrl.pathname.startsWith('/api/auth/')) {
      if (!['http://localhost:8765'].includes(req.headers.origin)) {
        json(403, { error: 'Invalid origin' });
        return;
      }
      let body = '';
      for await (const chunk of req) {
        body += chunk;
        if (body.length > 1024) throw Error('Request too large');
      }
      const input = JSON.parse(body || '{}');
      if (req.url === '/api/auth/start') {
        json(200, await auth.start(input.accountId));
        return;
      }
      if (req.url === '/api/auth/models') {
        json(200, await auth.models());
        return;
      }
      if (req.url === '/api/auth/test') {
        json(200, await auth.test(input.model));
        return;
      }
      if (req.url === '/api/auth/select') {
        json(200, await auth.select(input.accountId));
        return;
      }
      if (req.url === '/api/auth/signout') {
        json(200, await auth.signOut());
        return;
      }
      throw Error('Unknown account action');
    }
    if (req.method === 'POST' && req.url === '/api/dashboard') {
      if (!['http://localhost:8765'].includes(req.headers.origin)) {
        json(403, { error: 'Invalid origin' });
        return;
      }
      let body = '';
      for await (const chunk of req) {
        body += chunk;
        if (body.length > 512) throw Error('Request too large');
      }
      const { id, event } = JSON.parse(body);
      if (typeof id !== 'string' || !/^[a-zA-Z0-9-]{1,80}$/.test(id))
        throw Error('Invalid dashboard ID');
      if (event === 'heartbeat') lifecycle.heartbeat(id);
      else if (event === 'close') lifecycle.close(id);
      else throw Error('Invalid dashboard event');
      json(200, { ok: true });
      return;
    }
    if (req.method === 'GET' && req.url === '/voice.js') {
      res.writeHead(200, {
        'Content-Type': 'text/javascript; charset=utf-8',
        'Cache-Control': 'no-store',
      });
      res.end(fs.readFileSync(path.join(__dirname, 'voice.js')));
      return;
    }
    if (req.method === 'GET' && req.url === '/') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(fs.readFileSync(path.join(__dirname, 'index.html')));
      return;
    }
    if (req.method === 'GET' && req.url === '/api/status') {
      const out = await run(['devices']);
      let states = {};
      for (const [name, serial] of Object.entries(TVs)) {
        const row = out.split('\n').find((x) => x.startsWith(serial + '\t'));
        states[name] = row ? row.split(/\s+/)[1] : 'disconnected';
      }
      json(200, states);
      return;
    }
    if (req.method === 'POST' && req.url === '/api/command') {
      if (req.headers.origin !== 'http://localhost:8765') {
        json(403, { error: 'Invalid origin' });
        return;
      }
      let body = '';
      for await (const chunk of req) {
        body += chunk;
        if (body.length > 4096) throw Error('Request too large');
      }
      const input = JSON.parse(body);
      let { tv, action, url, value } = input;
      if (['appOpen', 'xboxLaunch'].includes(action) && typeof input.utterance === 'string') {
        const game =
          typeof input.stellaSession === 'string'
            ? stella.resolveGame(input.stellaSession, input.utterance)
            : xbox.resolveGameRequest(input.utterance);
        if (game) {
          tv = 'bottom';
          action = 'xboxLaunch';
          url = game.url;
        }
      }
      const targets = tv === 'both' ? ['top', 'bottom'] : [tv];
      const trace = stellaDiagnostics.start({
        source: input.stellaSession ? 'voice' : 'dashboard',
      });
      try {
        trace.event('device_request', {
          request: input.utterance || action + ' ' + tv,
          plan: { steps: [{ tv, action, query: url, value }] },
        });
        const respond = (result) => {
          trace.finish(
            result.canceled
              ? 'canceled'
              : result.results?.some((r) => !r.ok)
                ? 'failed'
                : 'completed',
            { results: result.results },
          );
          if (typeof input.stellaSession === 'string' && typeof input.utterance === 'string') {
            try {
              stella.recordCommand(input.stellaSession, input.utterance, result);
            } catch {}
          }
          json(200, { ...result, requestId: trace.id });
        };
        if (typeof action === 'string' && action.startsWith('xbox') && tv !== 'bottom')
          throw Error('Xbox commands must target Bottom TV, HDMI 1.');
        if (['stopRoutine', 'clearQueue', 'stopActions'].includes(action)) {
          respond({
            ...cancelOperations(
              tv,
              action === 'clearQueue' ? 'queued' : action === 'stopRoutine' ? 'running' : 'all',
              action === 'stopRoutine' ? 'plan' : undefined,
            ),
            results: [],
          });
          return;
        }
        if (action === 'nightMode' || action === 'routineRun') {
          respond(
            await runRoutine(action === 'nightMode' ? 'night-mode' : url, { requestId: trace.id }),
          );
          return;
        }
        if (['mirrorStart', 'mirrorStop'].includes(action) && tv === 'both')
          throw Error('Choose either Top TV or Bottom TV for mirroring.');
        const perform = async (t) => {
          try {
            const detail = await command(t, action, url, value, {
              source: input.stellaSession ? 'voice' : 'command',
              requestId: trace.id,
            });
            return {
              tv: t,
              action,
              ok: true,
              ...(detail && typeof detail === 'object' ? detail : {}),
            };
          } catch (e) {
            return { tv: t, action, ok: false, error: e.message, recovery: recoveryFor(e, action) };
          }
        };
        const results = await Promise.all(targets.map(perform));
        respond({ results });
        return;
      } catch (e) {
        trace.finish(e.name === 'AbortError' ? 'canceled' : 'failed', { error: e.message });
        throw e;
      }
    }
    json(404, { error: 'Not found' });
  } catch (e) {
    if (!res.destroyed) json(400, { error: e.message });
  }
});
server.listen(8765, 'localhost', () => {
  console.log('Command Center: http://localhost:8765');
  activity.add({
    action: 'server',
    outcome: 'started',
    message: 'Command Center started. Activity history is retained across restarts.',
  });
  remoteAccess.start().catch(() => {});
});
setInterval(() => {
  if (
    hostConfig.alwaysOn ||
    !lifecycle.expired() ||
    auth.pendingActive() ||
    xboxAuth.pendingActive() ||
    activePlans > 0 ||
    stella.active() ||
    stellaVoice.active() ||
    geminiLive.active() ||
    liveTasks.active() ||
    music.active() ||
    timers.active() ||
    Object.values(queue.status()).some(Boolean)
  )
    return;
  console.log('No dashboard tabs open for five minutes; stopping Command Center.');
  stella.close();
  stellaVoice.close();
  geminiLive.close();
  music.close();
  adSkipper.close();
  remoteAccess.close();
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 3000).unref();
}, 1000).unref();
