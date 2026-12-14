// Explicit, read-only project knowledge. This module has no command executor or file access.
const { validatePlan } = require('./ai-controls.cjs');
const TOPICS = [
  'overview',
  'routines',
  'devices',
  'capabilities',
  'voice',
  'memory',
  'phone',
  'troubleshooting',
  'apps',
  'timers',
  'ad_skipping',
  'tasks',
  'music',
];
const normalize = (s) =>
  String(s)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
function describeStep(s) {
  const target = s.tv === 'both' ? 'Both TVs' : s.tv === 'top' ? 'Top TV' : 'Bottom TV',
    q = s.query;
  const verbs = {
    up: 'Move up',
    down: 'Move down',
    left: 'Move left',
    right: 'Move right',
    select: 'Select the focused item',
    back: 'Go back',
    home: 'Open Fire TV Home',
    play: 'Resume current media',
    pause: 'Pause current media',
    volumeUp: 'Raise TV volume',
    volumeDown: 'Lower TV volume',
    mute: 'Toggle mute',
    powerOn: 'Wake the TV',
    powerDown: 'Request TV standby',
    youtube: 'Open YouTube',
    reconnect: 'Reconnect TV control',
    mirrorStart:
      'Prepare wireless display mirroring; the user selects the receiver in Windows Cast',
    mirrorStop: 'Prepare mirroring disconnection; the user confirms Disconnect in Windows Cast',
    recommendedHome: 'Open YouTube Home recommendations',
    savedSave: 'Save the current YouTube video to the local saved bin',
    qualityMax: 'Select the highest resolution offered for the current YouTube video',
    sleepCancel: 'Cancel the TV sleep timer',
    adResume: 'Resume YouTube ad skipping',
    adEnable: 'Enable YouTube ad skipping',
    adDisable: 'Disable YouTube ad skipping',
    xboxPowerOn: 'Wake the Xbox Series X',
    xboxPowerDown: 'Request Xbox sleep',
    xboxHome: 'Open Xbox Home',
    xboxBack: 'Send Xbox Back',
    xboxPlay: 'Resume Xbox media; this does not resume gameplay',
    xboxPause: 'Pause Xbox media; this does not pause gameplay',
  };
  const detail = {
    volumeSet: () => `Set TV volume to ${q}`,
    inputSet: () => `Switch to ${q === 'home' ? 'Fire TV Home' : q.replace(/^hdmi/i, 'HDMI ')}`,
    savedRandom: () =>
      `Play a random video from the local saved bin${q ? ' in category ' + q : ''}`,
    recommendedPlay: () =>
      `Play ${q === 'random' ? 'a random video' : q} from this TV's YouTube recommendations`,
    appOpen: () => `Open the installed TV app ${q}`,
    youtubeSearch: () => `Show YouTube search results for ${q} without selecting a video`,
    videoSearch: () => `Search YouTube for ${q} and request playback`,
    sleepSet: () => `Set a TV sleep timer for ${q} minutes`,
    adPause: () => `Pause YouTube ad skipping for ${q} minutes`,
    routineRun: () => `Run the saved routine ${q}`,
    xboxButton: () => `Send the Xbox ${q} button`,
    xboxLaunch: () => `Wake Xbox, select bottom TV HDMI 1, and request launch of ${q}`,
  };
  const action = detail[s.action]?.() || verbs[s.action] || 'Unsupported saved action';
  return `${target}: ${action}${s.count > 1 ? ' (' + s.count + ' steps)' : ''}.`;
}
function createKnowledge({ getRoutines = () => [], getConfig = () => ({}), now = Date.now } = {}) {
  function routines() {
    return getRoutines()
      .slice(0, 50)
      .map((r) => {
        const base = { id: String(r.id).slice(0, 80), name: String(r.name).slice(0, 80) };
        try {
          const plan = validatePlan({ message: base.name, steps: r.steps });
          return {
            ...base,
            execution: 'concurrent',
            scheduling:
              'Independent TV and Xbox actions start together. Wake prerequisites precede input changes; same-device actions coordinate safely. Failure blocks dependent actions while unrelated branches can finish. Saved list positions do not imply a global queue. Music may run concurrently in the same request.',
            stepCount: plan.steps.length,
            steps: plan.steps.map((s, i) => ({
              order: i + 1,
              tv: s.tv,
              action: s.action,
              count: s.count,
              query: s.query,
              description: describeStep(s),
            })),
          };
        } catch {
          return {
            ...base,
            unavailable: true,
            reason: 'The saved steps failed validation. Review this routine in Manage routines.',
          };
        }
      });
  }
  function find(query) {
    const all = routines(),
      key = normalize(query);
    let matches = all.filter((r) => r.id === query || normalize(r.name) === key);
    if (!matches.length && key)
      matches = all.filter(
        (r) => key.includes(normalize(r.name)) || normalize(r.name).includes(key),
      );
    return matches;
  }
  function routineInfo(query) {
    const all = routines();
    if (!query)
      return {
        routines: all.map(({ id, name, stepCount, unavailable }) => ({
          id,
          name,
          stepCount,
          unavailable,
        })),
      };
    const matches = find(query);
    if (matches.length === 1) return { routine: matches[0] };
    return {
      clarification: matches.length
        ? 'More than one saved routine matches. Ask which one.'
        : 'No saved routine matches. Ask the user to choose an actual saved routine name.',
      routines: (matches.length ? matches : all).map(({ id, name }) => ({ id, name })),
    };
  }
  function read(topic = 'overview') {
    if (!TOPICS.includes(topic)) throw Error('Choose a supported Command Center knowledge topic.');
    const config = getConfig();
    const platform = config.platform || process.platform,
      isPi = platform === 'linux' && process.env.STELLA_PI === '1';
    const host = isPi
      ? 'Stella Raspberry Pi'
      : platform === 'linux'
        ? 'Linux Command Center host'
        : 'Command Center host computer';
    const hostRequirement = isPi
      ? 'The Pi needs power and network access. The PC can be closed or off for Pi music, ad skipping and accepted device tasks. A browser-based conversation ends when its browser disconnects.'
      : 'The Command Center host must stay running and connected.';
    const facts = {
      devices: {
        stella: { name: 'Stella', host, platform, computerRequiredForPiServices: !isPi },
        layout: [
          { id: 'top', type: 'Fire TV' },
          { id: 'bottom', type: 'Fire TV' },
        ],
        xbox: {
          model: 'Xbox Series X',
          tv: 'bottom',
          input: 'HDMI 1',
          mediaPauseOnly: true,
          installedGames: (config.xboxGames || []).slice(0, 100).map((g) => ({
            name: String(g.name).slice(0, 180),
            aliases: (g.aliases || []).slice(0, 16).map((a) => String(a).slice(0, 160)),
            ...(g.includedContent
              ? { includedContent: g.includedContent.slice(0, 12), note: g.note }
              : {}),
          })),
        },
        notes: [
          'Layout is configuration, not current device state. Ask for live status to check current power, playback, app or input.',
          'The Pi can prepare the top or bottom TV mirroring receiver. The source Windows PC must remain awake; press Win + K on that PC and select the TV. The Pi cannot open the PC Cast panel or automatically complete its screen connection. A Windows-host controller can open Cast. Disconnect still requires the sender user action.',
        ],
      },
      capabilities: {
        supported: [
          'TV power, playback, volume, mute toggle and navigation',
          'Open installed TV apps and switch HDMI/AV/Fire TV inputs',
          'YouTube channel/creator/topic search results without autoplay (youtubeSearch); channel requests display relevant search results, not a verified channel page. YouTube recommendations and requested video playback; broad creator/topic requests vary relevant videos using a local history of the last 200 selections shared across TVs and restarts, while specifically named titles can repeat',
          'Save YouTube videos locally and play random saved videos',
          'Highest offered YouTube resolution for the current video',
          'Saved multi-step routines and TV sleep timers',
          'YouTube ad skipping, including available Skip/Next controls',
          'Xbox power, installed-title launch using unique short names or abbreviations, navigation and media controls; ambiguous games ask for clarification and shared hubs still need an in-game selection',
          'Prepare wireless screen mirroring',
          'Read-only explanations of saved routines and Command Center features',
          'Live weather from Open-Meteo and sourced web lookups through the selected connected ChatGPT model; these can run while device tasks continue',
        ],
        limits: [
          'Xbox media pause cannot pause gameplay.',
          'Mute is a toggle; an unknown mute state cannot be assumed.',
          'No purchases, installs, sign-in or account changes.',
          'Commands are validated and verified. Independent actions run concurrently; failures stop dependent actions while unrelated branches can finish.',
          'Cancellation stops remaining work; already-sent actions can remain in effect.',
        ],
      },
      voice: {
        assistantName: 'Stella',
        hostPlatform: platform,
        runsOn: host,
        hostRequirement,
        live: {
          voice: config.live?.voice || 'Sulafat',
          model: config.live?.model || 'Gemini Live',
          inference: 'Online Gemini audio conversation, not a model running locally on the Pi',
          sessionLimitSeconds: 300,
          idleLimitSeconds: 60,
          microphone:
            'The main dashboard uses the browser device microphone only during an active conversation; closing or hiding it releases the microphone.',
          audioOutput:
            'The main dashboard plays replies through its browser device. The separate Pi voice page produces replies through the Pi speaker output.',
          interruptible: true,
        },
        regular: {
          engine: config.localSpeech?.engine || 'Optional local Kokoro neural voice',
          localVoiceInstalled: config.localSpeech?.installed ?? null,
          textModel: 'The dashboard-selected connected ChatGPT model',
        },
        nativePi: isPi
          ? {
              url: 'http://localhost:8768/',
              typedConversation: true,
              output: 'Pi speaker output; external when connected',
              microphoneSetup: 'Check the host audio settings.',
              nativeMicrophoneAutomaticStart: false,
            }
          : null,
        wakeWord: { name: 'Stella', active: false, setup: 'Requires separate setup' },
      },
      memory: {
        profile:
          'Preferred name, nickname, title and personality are provided to Live when a session starts.',
        savedMemoryEnabled: config.memory?.enabled === true,
        savedMemoryCount: config.memory?.count ?? 0,
        regular:
          'Explicit saved memories are available to regular Stella when enabled. Use remember that, forget, or Saved memory settings.',
        live: config.memory?.live?.enabled
          ? 'Live can recall enabled saved facts and saved text conversations from the last 30 days, within 50 sessions / 500 turns. It saves completed turns automatically, has explicit remember/forget tools, and records no audio. Historical commands must never be replayed.'
          : 'Live cross-session memory is off. It only has the current session and supplied profile/project facts.',
        liveMemory: config.memory?.live || { enabled: false },
        diagnostics:
          'Diagnostics are separate from personal memory. Persistent request logging is optional and off by default.',
      },
      phone: {
        enabled: config.phone?.enabled === true,
        listening: config.phone?.listening === true,
        how: 'First set STELLA_REMOTE_BIND to the host’s private LAN address, restart the server and enable Phone access in settings. Generate a pairing code on the host. Open the displayed local-network HTTPS address on the phone using the same home Wi-Fi and enter the six-digit code.',
        notes: [
          hostRequirement,
          'The iPhone certificate profile may need to be installed and trusted. Do not disable browser security protections.',
          'Paired devices can be revoked in Phone access.',
          'Gemini credentials stay on the Stella host. Phone/browser access depends on the available connection route; the PC SSH helper must run when using its localhost links.',
        ],
      },
      music: {
        assistantName: 'Stella',
        provider: 'Apple Music via Music Assistant',
        defaultTarget:
          'The configured Pi Music Assistant player and external speakers, even after a TV command. Explicit TV/YouTube/Xbox targets retain their own routing.',
        settings: config.music || { enabled: false, connected: false },
        supported: [
          'Search and choose songs, artists, albums or playlists, including saved Apple Music playlists',
          'Play, enqueue, pause, resume, stop, next/previous, shuffle and music volume; a named shuffle request plays that playlist shuffled, and shuffle on/off alone changes only the setting',
          'Stop after this song finishes; cancel with cancel stopping after this song',
          'Read current song and queue from the configured player',
          'Music lowers for the whole active Live conversation and restores afterward when listening-volume ducking is enabled',
        ],
        setup: config.music?.connected
          ? 'Music Assistant is connected according to the latest host check. Apple Music authorization and player selection are managed there; do not request sign-in again without a connection error.'
          : 'Check Music Assistant connection settings on the Stella host. Apple Music browser sign-in alone does not connect this player.',
        volumePolicy: 'Use configured volume and ducking settings.',
        stopAfterSong: {
          precision:
            'Approximately one second; requires known track duration and playback position',
          continuesAfterLiveEnds: true,
          canceledBy: [
            'Explicit cancel stopping after this song',
            'Stop, Next, Previous or replacement playback through Stella',
          ],
          pauseResume:
            'Pause suspends its owned native timer; resume recalculates remaining playback time.',
        },
        limits: [
          'Music Assistant Apple Music playback needs a valid subscription and authorization.',
          'Bluetooth speaker availability is independent of the Music Assistant player connection; an idle connected player does not prove the speakers are on.',
          'Do not promise lossless or Dolby Atmos over this Bluetooth speaker route.',
          'Credentials stay on the host; no purchases or subscription changes.',
          'Playback is reported as confirmed only when observed player/queue state supports it.',
        ],
      },
      tasks: {
        queue: config.tasks || { tasks: [], recent: [] },
        notes: [
          'Accepted Live requests start concurrently, including requests that continue after earlier voice sessions. Same-device actions use short resource locks; prerequisites and explicit then/before/after ordering remain enforced.',
          'New speech or another command does not cancel accepted work. Say stop/cancel or use Stop active tasks to stop active Live work and unsent dependent actions.',
          'An individual task may fail or time out; its result is reported and other active tasks remain independent.',
        ],
      },
      apps: {
        catalog: config.apps || {},
        notes: [
          'This is the last cached installed-TV-app scan, not a fresh scan or proof that an app is currently open. Refresh the app catalog on the dashboard if it is outdated.',
        ],
      },
      timers: {
        timers: config.timers || [],
        notes: [
          'These are configured sleep timers. Reading them does not schedule or cancel anything. A timer requests TV standby when due.',
        ],
      },
      ad_skipping: {
        settings: config.adSkipping || {},
        notes: [
          'Ad skipping is scoped to YouTube on each TV, not Xbox or other TV inputs.',
          'A paired direct YouTube connection can act when the app reports an available Skip or Next control. The screen-check fallback uses its configured polling interval.',
          hostRequirement,
          'Some ads cannot be skipped. Availability, playback, manual-control cooldowns and connection health affect actual timing.',
        ],
      },
      troubleshooting: {
        guide: [
          'If a TV is unreachable, turn it on with its remote, check its home-network connection, then use Reconnect TV.',
          'For a failed command, inspect its actual result and Recent activity or Stella debug history before retrying.',
          'For Xbox launch, verify the Microsoft connection, installed title/alias and bottom TV HDMI 1.',
          'For YouTube ad skipping, use YouTube on the target TV and check its monitor/pairing status. Skipping requires a skip/next control actually offered by YouTube.',
          'Live key/model/quota errors stop the trial; no automatic paid fallback is used.',
          'Voice/profile changes need a fresh live session.',
        ],
      },
    };
    const base = {
      readOnly: true,
      checkedAt: now(),
      source: 'Current Command Center configuration and implemented feature definitions',
      stateWarning:
        'These are saved configuration/capabilities, not proof of current TV state or completed actions.',
    };
    if (topic === 'routines') return { ...base, topic, ...routineInfo() };
    if (topic !== 'overview') return { ...base, topic, ...facts[topic] };
    return {
      ...base,
      topic,
      topics: TOPICS,
      devices: facts.devices,
      capabilities: facts.capabilities,
      voice: facts.voice,
      memory: facts.memory,
      phone: facts.phone,
      music: facts.music,
      routines: routines(),
    };
  }
  function answer(text) {
    if (
      !/\b(?:explain|describe|tell\b.+\babout|(?:run|walk|talk)\b.+\bthrough|what\b.+\b(?:does|do|steps|routine)|how\b.+\b(?:works?|configured|set up))\b/i.test(
        text,
      )
    )
      return null;
    if (
      !/\b(?:routines?|scenes?|setup|night mode|quiet mode)\b|\b(?:run|walk|talk)\b.+\bthrough\b/i.test(
        text,
      )
    )
      return null;
    const matches = find(text);
    if (matches.length !== 1)
      return matches.length > 1
        ? {
            kind: 'clarify',
            reply:
              'Which saved routine do you mean: ' + matches.map((r) => r.name).join(', ') + '?',
            results: [],
          }
        : null;
    if (/\b(?:and|then)\s+(?:then\s+)?(?:run|start|activate|execute|do)\b/i.test(text))
      return {
        kind: 'clarify',
        reply:
          'I can explain the routine first. Please make a separate request when you want me to run it.',
        results: [],
      };
    const routine = matches[0];
    return {
      kind: 'answer',
      readOnly: true,
      knowledge: { routine },
      reply: routine.unavailable
        ? routine.reason
        : `The saved ${routine.name} routine has ${routine.stepCount} steps: ` +
          routine.steps.map((s) => s.order + '. ' + s.description).join(' ') +
          ' ' +
          routine.scheduling +
          ' This is an explanation; I have not run it.',
      sources: [],
      results: [],
    };
  }
  function context(text) {
    const snapshot = read('overview'),
      matches = find(text);
    return {
      ...snapshot,
      routines: matches.length
        ? matches.slice(0, 4)
        : snapshot.routines.map(({ id, name, stepCount }) => ({ id, name, stepCount })),
    };
  }
  return { read, routineInfo, answer, context };
}
module.exports = { createKnowledge, describeStep, TOPICS };
