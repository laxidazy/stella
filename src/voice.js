function launchReference(text) {
  const m =
    /^(?:(?:open|launch|start|load|boot)(?:\s+up)?|play|pull\s+up|bring\s+up|fire\s+up|put\s+on)\s+(.+?)(?:\s+please)?[.!?]*$/i.exec(
      String(text).trim(),
    );
  return m ? m[1].trim() : null;
}
function backgroundFragment(text, previous) {
  const s = String(text)
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
  if (!s || /\bstella\b/.test(s) || previous?.assistant?.trim().endsWith('?')) return false;
  if (
    /^(?:and then|oh (?:god|man)|we re|i was|he was|she was|they were|you know)\b/.test(s) &&
    /\b(?:the|a|an|to|and|but|like|getting|going|just|was|were|so)$/.test(s) &&
    !/\b(?:tv|xbox|music|play|open|turn|volume|stop|pause|shuffle|hdmi)\b/.test(s)
  )
    return true;
  return /^(?:uh+|um+|and then|i was just|and i was like|you know what i|we re getting (?:a|the))$/.test(
    s,
  );
}
if (typeof window !== 'undefined') window.stellaBackgroundFragment = backgroundFragment;
function isStopCommand(text) {
  const s = String(text)
    .toLowerCase()
    .replace(/[^a-z0-9 ]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^(?:hey )?stella\b\s*/, '')
    .replace(/^(?:(?:can|could|would) you|i want you to)\s+/, '')
    .replace(/\bplease\b/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return /^(?:stop|cancel|abort|never mind|nevermind|(?:stop|cancel|abort) (?:(?:all|the|my|those|these|both|pending|queued|remaining|current|live) )*(?:tasks?|commands?|requests?|routines?|queue|everything|that|it)|stop what you are doing|stop what you re doing)$/.test(
    s,
  );
}
function volumeNumber(value) {
  if (/^\d+$/.test(value)) return Number(value);
  const units = [
    'zero',
    'one',
    'two',
    'three',
    'four',
    'five',
    'six',
    'seven',
    'eight',
    'nine',
    'ten',
    'eleven',
    'twelve',
    'thirteen',
    'fourteen',
    'fifteen',
    'sixteen',
    'seventeen',
    'eighteen',
    'nineteen',
  ];
  if (units.includes(value)) return units.indexOf(value);
  if (value === 'one hundred' || value === 'a hundred') return 100;
  const parts = value.split(' '),
    tens = {
      twenty: 20,
      thirty: 30,
      forty: 40,
      fifty: 50,
      sixty: 60,
      seventy: 70,
      eighty: 80,
      ninety: 90,
    };
  if (
    tens[parts[0]] &&
    (parts.length === 1 ||
      (parts.length === 2 && units.indexOf(parts[1]) > 0 && units.indexOf(parts[1]) < 10))
  )
    return tens[parts[0]] + (parts[1] ? units.indexOf(parts[1]) : 0);
  return NaN;
}
function parseYouTubeSearch(text, defaultTv) {
  if (typeof text !== 'string' || !['top', 'bottom', 'both'].includes(defaultTv)) return null;
  let s = text
    .trim()
    .replace(/^(?:hey\s+)?stella[, ]*/i, '')
    .replace(/^(?:(?:can|could|would) you(?: please)?|please)\s+/i, '')
    .replace(/[.!?]+$/, '')
    .trim();
  if (
    /\b(?:don't|dont|do not|never|except|instead of|google|internet|web|browser|how (?:do|can|to)|what happens)\b/i.test(
      s,
    ) ||
    /\b(?:and|then|also)\s+(?:turn|power|switch|open|play|pause|mute|set|search|pull|show|start|launch|stop|shut)\b/i.test(
      s,
    )
  )
    return null;
  let tv = defaultTv;
  const target =
    /(?:\s+(?:on|to|for))?\s+(?:the\s+)?(top|upper|bottom|lower|both|all)(?:\s+(?:tvs?|televisions?|screens?))?\s*$/i.exec(
      s,
    );
  const hasTarget = !!target;
  if (target) {
    tv = /^(?:both|all)$/i.test(target[1])
      ? 'both'
      : /^(?:top|upper)$/i.test(target[1])
        ? 'top'
        : 'bottom';
    s = s.slice(0, target.index).trim();
  }
  const youtube = /\byou\s*tube\b/i.test(s),
    channel = /\bchannel\b/i.test(s);
  s = s.replace(/\s+(?:on|in|from)\s+(?:you\s*tube)\s*$/i, '').trim();
  let query;
  const search =
    /^(?:search(?:\s+(?:you\s*tube))?(?:\s+for)?|look\s+for|find|look\s+up)\s+(.+)$/i.exec(s);
  const results =
    /^(?:show(?:\s+me)?|open|pull\s+up|bring\s+up)\s+(?:(?:you\s*tube)\s+)?(?:search\s+)?results\s+(?:for|about)\s+(.+)$/i.exec(
      s,
    );
  const creator =
    /^(?:open|show(?:\s+me)?|pull\s+up|bring\s+up|find)\s+(.+?)(?:['’]s|s')?\s+channel$/i.exec(s);
  if (search && (youtube || channel || hasTarget)) query = search[1];
  else if (results) query = results[1];
  else if (creator) query = creator[1].replace(/['’]s$/i, '') + ' channel';
  if (!query) return null;
  query = query.replace(/\s+please$/i, '').trim();
  if (!query || query.length > 160 || /[\x00-\x1f\x7f]/.test(query))
    throw Error('Use a YouTube search of 1–160 characters.');
  return { tv, action: 'youtubeSearch', url: query };
}
function parseVoice(text, defaultTv) {
  const youtubeSearch = parseYouTubeSearch(text, defaultTv);
  if (youtubeSearch) return youtubeSearch;
  let s = text
    .toLowerCase()
    .replace(/[^a-z0-9 ]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  s = s.replace(/^(?:hey )?stella\b\s*/, '');
  s = s
    .replace(/^(?:can|could|would) you(?: please)?\s+/, '')
    .replace(/^please\s+/, '')
    .replace(/^(?:i (?:want|need|would like) you to|let s)\s+/, '');
  s = s
    .replace(
      /^(?:open(?: up)?|launch|pull up|bring up|put up|throw|put|start|play) (?:the )?(?:you ?tube)(?: app)?(?: on)?(?= (?:the )?(?:bottom|lower|upper|top|both|all)(?: tvs?| screens?)?$|$)/,
      'open youtube on',
    )
    .replace(/^open youtube on$/, 'open youtube');
  s = s.replace(
    /^open up (?=(?:the )?(?:netflix|prime video|amazon prime video|hulu|peacock|disney plus|paramount plus|xbox)\b)/,
    'open ',
  );
  s = s.replace(
    /^(play|open) (?:a |any )?(?:random )?saved (?:video|videos)(?= on |$)/,
    'play a random video from the saved bin',
  );
  // A single action on two coordinated TV names is one both-TV target.
  s = s
    .replace(
      /\b(?:the )?(?:top|upper)(?: (?:tv|television|screen))? and (?:the )?(?:bottom|lower)(?: (?:tv|television|screen))?\b/g,
      'both tvs',
    )
    .replace(
      /\b(?:the )?(?:bottom|lower)(?: (?:tv|television|screen))? and (?:the )?(?:top|upper)(?: (?:tv|television|screen))?\b/g,
      'both tvs',
    );
  if (
    !/\b(top|upper|bottom|lower|both|all|xbox)\b/.test(s) &&
    /\b(tvs|televisions|screens)\b/.test(s)
  )
    s = 'both ' + s;
  const center = s
    .replace(/\b(?:the|my|please)\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (
    /^(?:(?:(?:turn|power|switch) on|wake(?: up)?) command center|(?:turn|power|switch) command center on|command center (?:(?:turn|power|switch) on|on|wake(?: up)?))$/.test(
      center,
    )
  )
    return { tv: 'both', action: 'powerOn' };
  if (
    /^(?:(?:(?:turn|power|switch|shut) off|(?:power|shut) down|sleep) command center|(?:turn|power|switch|shut) command center (?:off|down)|command center (?:(?:turn|power|switch|shut) off|(?:power|shut) down|off|sleep))$/.test(
      center,
    )
  )
    return { tv: 'both', action: 'powerDown' };
  if (
    /^(?:command center )?(?:mirror my (?:computer|laptop|screen)|start mirroring)(?: on| to)? (?:the )?top (?:tv|screen)$/.test(
      s,
    )
  )
    return { tv: 'top', action: 'mirrorStart' };
  if (
    /^(?:command center )?(?:stop mirroring|disconnect mirroring)(?: on| from)? (?:the )?top (?:tv|screen)$/.test(
      s,
    )
  )
    return { tv: 'top', action: 'mirrorStop' };
  if (
    /^(?:command center )?(?:mirror my (?:computer|laptop|screen)|start mirroring)(?: on (?:the )?bottom (?:tv|screen))?$/.test(
      s,
    )
  )
    return { tv: 'bottom', action: 'mirrorStart' };
  if (/^(?:command center )?(?:stop mirroring|disconnect mirroring)$/.test(s))
    return { tv: 'bottom', action: 'mirrorStop' };
  s = s
    .replace(/^(hey )?(chat|command center)\b\s*/, '')
    .replace(/\bplease\b/g, '')
    .trim();
  // Explicit Xbox commands are parsed before generic TV app names.
  const scenes = {
    'start gaming': 'Start gaming',
    'gaming mode': 'Start gaming',
    'let s play': 'Start gaming',
    'lets play': 'Start gaming',
    'done gaming': 'Done gaming',
    'i m done gaming': 'Done gaming',
    'gaming break': 'Gaming break',
    'take a gaming break': 'Gaming break',
  };
  if (scenes[s]) return { tv: 'both', action: 'routineRun', url: scenes[s] };
  if (/\bxbox\b/.test(s)) {
    if (/\b(don t|dont|do not|never|except|and|then)\b/.test(s))
      throw Error('Use one Xbox command at a time, or a saved gaming routine.');
    if (/\b(top|upper|both|all)\b/.test(s))
      throw Error('The Xbox is connected to Bottom TV, HDMI 1.');
    if (
      /^(?:open(?: up)?|pull up|bring up|put on|show|switch to) (?:the |my )?xbox(?: series x)?(?: on (?:the )?(?:bottom|lower) (?:tv|screen|television))?$/.test(
        s,
      )
    )
      return { tv: 'bottom', action: 'xboxPowerOn', showXbox: true };
    const x = s
      .replace(/\b(?:xbox|series x|console|the)\b/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    if (/^(?:turn on|power on|wake|wake up|start|connect)$/.test(x))
      return { tv: 'bottom', action: 'xboxPowerOn' };
    if (/^(?:turn off|power down|sleep|shut down)$/.test(x))
      return { tv: 'bottom', action: 'xboxPowerDown' };
    const simple = {
      home: 'xboxHome',
      'go home': 'xboxHome',
      back: 'xboxBack',
      'go back': 'xboxBack',
      play: 'xboxPlay',
      resume: 'xboxPlay',
      pause: 'xboxPause',
    };
    if (simple[x]) return { tv: 'bottom', action: simple[x] };
    const press =
      /^(?:press |move |navigate )?(a|b|x|y|up|down|left|right|menu|view|nexus)(?: button)?(?: on)?$/.exec(
        x,
      );
    if (press)
      return {
        tv: 'bottom',
        action: 'xboxButton',
        url: {
          a: 'A',
          b: 'B',
          x: 'X',
          y: 'Y',
          up: 'Up',
          down: 'Down',
          left: 'Left',
          right: 'Right',
          menu: 'Menu',
          view: 'View',
          nexus: 'Nexus',
        }[press[1]],
      };
    const launch = launchReference(x);
    if (launch && launch.replace(/\s+on$/, '').trim())
      return { tv: 'bottom', action: 'xboxLaunch', url: launch.replace(/\s+on$/, '').trim() };
    throw Error('Try “start gaming,” “Xbox home,” or “open Halo on Xbox.”');
  }
  if (/^(?:stop|cancel) (?:the )?(?:current )?(?:routine|ai request)$/.test(s))
    return { tv: 'both', action: 'stopRoutine' };
  if (/^(?:(?:start|activate|enable|run|turn on|set|switch to) )?night mode$/.test(s))
    return { tv: 'both', action: 'nightMode' };
  const routine = /^(?:run|start|activate) (?:the )?routine (.+)$/.exec(s);
  if (routine) return { tv: 'both', action: 'routineRun', url: routine[1] };
  const cancelSleep =
    /^cancel (?:(?:the|my|top|upper|bottom|lower|both|all|tv|tvs) )*sleep timers?(?: (?:on|for) (?:(?:the|top|upper|bottom|lower|both|all|tv|tvs)\s*)+)?$/.test(
      s,
    );
  if (!cancelSleep && /\b(don t|dont|do not|never|cancel|stop listening|and|then|except)\b/.test(s))
    throw Error('Use one command at a time, such as “pause top TV.”');
  const top = /\b(top|upper)\b/.test(s),
    bottom = /\b(bottom|lower)\b/.test(s),
    both = /\b(both|all)\b/.test(s);
  if ((top && bottom) || (both && (top || bottom))) throw Error('Choose top, bottom, or both.');
  const tv = both ? 'both' : top ? 'top' : bottom ? 'bottom' : defaultTv;
  if (cancelSleep) return { tv, action: 'sleepCancel' };
  const power = s
    .replace(
      /\b(top|upper|bottom|lower|both|all|tv|tvs|television|televisions|screen|screens|the|my|please)\b/g,
      ' ',
    )
    .replace(/\s+/g, ' ')
    .trim();
  if (/^(?:(?:turn|power|switch) on|wake(?: up)?|turn on)$/i.test(power))
    return { tv, action: 'powerOn' };
  if (/^(?:(?:turn|switch|shut) off|power (?:off|down)|shut down|sleep|standby)$/i.test(power))
    return { tv, action: 'powerDown' };
  let command = s
    .replace(
      /\b(top|upper|bottom|lower|both|all|tv|tvs|television|televisions|screen|screens|the|on|to|for|my)\b/g,
      ' ',
    )
    .replace(/\s+/g, ' ')
    .trim();
  if (/^(?:clear|empty) (?:queued commands|queue)$/.test(command))
    return { tv, action: 'clearQueue' };
  if (/^stop (?:actions|commands)$/.test(command)) return { tv, action: 'stopActions' };
  const adPause = /^pause (?:ad skipping|ads)(?: (.+?) minutes?)?$/.exec(command);
  if (adPause) {
    const minutes = adPause[1] ? volumeNumber(adPause[1]) : 30;
    if (
      /-\s*\d|\bminus\b/i.test(text) ||
      !Number.isInteger(minutes) ||
      minutes < 1 ||
      minutes > 1440
    )
      throw Error('Pause ad skipping for 1–1440 minutes.');
    return { tv, action: 'adPause', value: minutes };
  }
  if (/^resume (?:ad skipping|ads)$/.test(command)) return { tv, action: 'adResume' };
  if (/^(?:enable ad skipping|turn ad skipping)$/.test(command)) return { tv, action: 'adEnable' };
  if (/^(?:disable ad skipping|turn ad skipping off)$/.test(command))
    return { tv, action: 'adDisable' };
  const sleep =
    /^(?:(?:turn|power|shut) (?:off|down) in|(?:set )?(?:a )?sleep timer(?: in)?) (.+?) (minutes?|hours?)$/.exec(
      command,
    );
  if (sleep) {
    const count = volumeNumber(sleep[1]),
      minutes = count * (sleep[2].startsWith('hour') ? 60 : 1);
    if (
      /-\s*\d|\bminus\b/i.test(text) ||
      !Number.isInteger(minutes) ||
      minutes < 1 ||
      minutes > 1440
    )
      throw Error('Use a sleep timer from 1 to 1440 minutes.');
    return { tv, action: 'sleepSet', value: minutes };
  }
  const input =
    /^(?:(?:switch|change|set|show|open|select)(?: (?:input|source))? )?(?:input )?(hdmi\s*(?:[1-3]|one|two|three)|av|a v|composite|fire|fire tv|home)$/.exec(
      command,
    );
  if (input) {
    let source = input[1].replace(/\s+/g, '');
    source = source
      .replace(/one$/, '1')
      .replace(/two$/, '2')
      .replace(/three$/, '3');
    return {
      tv,
      action: 'inputSet',
      url: /^(?:fire|firetv|home)$/.test(source) ? 'home' : source === 'composite' ? 'av' : source,
    };
  }
  if (
    /^(?:(?:set|use|play|make|switch)(?: youtube| video| videos)?(?: at| in)? )?(?:(?:youtube|video) )?(?:max|maximum|highest|best)(?: available| allowed| possible)? quality$/.test(
      command,
    ) ||
    /^(?:set|change)(?: youtube| video)? quality (?:max|maximum|highest|best)(?: available| allowed| possible)?$/.test(
      command,
    )
  )
    return { tv, action: 'qualityMax' };
  if (
    /^(?:save|keep|bookmark) (?:this|current)(?: youtube)? video(?: in (?:saved )?bin)?$/.test(
      command,
    )
  )
    return { tv, action: 'savedSave' };
  command = command.replace(/from saved (?:ben|band)$/, 'from saved bin');
  const savedFilter =
    /^(?:play|watch) (?:(?:a|random) )*(?:video )?from (?:saved )?(favorites|.+?)(?: saved bin)$/.exec(
      command,
    );
  if (savedFilter) return { tv, action: 'savedRandom', url: savedFilter[1] };
  if (/^(?:play|watch) (?:(?:a|random) )*(?:video )?from favorites$/.test(command))
    return { tv, action: 'savedRandom', url: 'favorites' };
  if (
    /^(?:play|watch|open) (?:(?:a|any|random) )*(?:video )?(?:from|off|out of) (?:saved |video )?bin$/.test(
      command,
    )
  )
    return { tv, action: 'savedRandom' };
  if (/^(?:show|open)(?: youtube)? (?:recommendations|recommended(?: videos)?)$/.test(command))
    return { tv, action: 'recommendedHome' };
  if (
    /^(?:play|open|watch) (?:(?:a|any|some|random) )*(?:youtube )?(?:video|recommended video|recommendation)(?: (?:from|off)(?: of)?(?: youtube)? (?:recommendations|recommended(?: videos)?))?$/.test(
      command,
    ) &&
    /recommend/.test(command)
  )
    return { tv, action: 'recommendedPlay', url: 'random' };
  const recommendation =
    /^(?:play|open|watch) (first|second|third|fourth|fifth|[1-5]) (?:(?:recommended|recommendation)(?: video)?|video from (?:youtube )?recommendations)$/.exec(
      command,
    );
  if (recommendation)
    return {
      tv,
      action: 'recommendedPlay',
      url: String(
        { first: 1, second: 2, third: 3, fourth: 4, fifth: 5 }[recommendation[1]] ||
          recommendation[1],
      ),
    };
  const recommendationTitle =
    /^(?:play|open|watch) (.+?) (?:from|off)(?: youtube)? (?:recommendations|recommended(?: videos)?)$/.exec(
      command,
    );
  if (recommendationTitle)
    return {
      tv,
      action: 'recommendedPlay',
      url: /^(?:(?:a|any|some|random) )*(?:youtube )?video$/.test(recommendationTitle[1])
        ? 'random'
        : recommendationTitle[1],
    };
  const exact = /^(?:set|change)(?: (?:volume|sound))? (.+)$/.exec(command);
  if (exact) {
    const value = volumeNumber(exact[1]);
    if (Number.isFinite(value)) {
      if (/-\s*\d|\bminus\b/i.test(text) || !Number.isInteger(value) || value < 0 || value > 100)
        throw Error('Volume must be a whole number from 0 to 100.');
      return { tv, action: 'volumeSet', value };
    }
  }
  const actions = {
    pause: /^(pause|pause video|pause playback)$/,
    play: /^(play|resume|play video|resume video|resume playback)$/,
    youtube: /^(open|launch|start) (youtube|you tube)$/,
    home: /^(home|go home|go back home|go home screen)$/,
    back: /^(back|go back)$/,
    volumeUp:
      /^(volume up|turn up|turn volume up|turn up volume|raise volume|increase volume|louder)$/,
    volumeDown:
      /^(volume down|turn down|turn volume down|turn down volume|decrease volume|reduce volume|quieter)$/,
    mute: /^(mute|toggle mute)$/,
    up: /^(up|move up|navigate up)$/,
    down: /^(down|move down|navigate down)$/,
    left: /^(left|move left|navigate left)$/,
    right: /^(right|move right|navigate right)$/,
    select: /^(select|ok|okay|enter)$/,
    reconnect: /^(reconnect|connect)$/,
  };
  const matches = Object.entries(actions).filter(([, pattern]) => pattern.test(command));
  if (matches.length !== 1) {
    const app =
      /^(?:open(?: up)?|launch|start|(?:pull|bring|put) up(?= (?:the )?(?:youtube|netflix|peacock|prime video|amazon prime video|hulu|disney plus)(?: app)?$)) (?:the )?(.+?)(?: app)?$/.exec(
        s
          .replace(
            /\s+(?:on\s+)?(?:the\s+)?(?:top|upper|bottom|lower|both|all)(?:\s+(?:tvs?|screens?))?$/,
            '',
          )
          .trim(),
      );
    if (app) return { tv, action: 'appOpen', url: app[1] };
    throw Error(
      'Command not recognized. Try “pause top TV,” “open Netflix on bottom TV,” or “volume up.”',
    );
  }
  if (!['top', 'bottom', 'both'].includes(tv)) throw Error('Choose a target TV.');
  return { tv, action: matches[0][0] };
}
if (typeof module !== 'undefined')
  module.exports = {
    backgroundFragment,
    parseVoice,
    isStopCommand,
    launchReference,
    volumeNumber,
    parseYouTubeSearch,
  };
if (typeof window !== 'undefined') window.isStopCommand = isStopCommand;
if (typeof document !== 'undefined') {
  const dashboardId = crypto.randomUUID
    ? crypto.randomUUID()
    : Array.from(crypto.getRandomValues(new Uint8Array(16)), (n) =>
        n.toString(16).padStart(2, '0'),
      ).join('');
  const dashboardEvent = (event) => JSON.stringify({ id: dashboardId, event });
  function heartbeat() {
    fetch('/api/dashboard', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: dashboardEvent('heartbeat'),
    }).catch(() => {});
  }
  heartbeat();
  const heartbeatTimer = setInterval(heartbeat, 30000);
  window.addEventListener('pageshow', heartbeat);
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) heartbeat();
  });
  window.addEventListener('pagehide', () => {
    navigator.sendBeacon(
      '/api/dashboard',
      new Blob([dashboardEvent('close')], { type: 'application/json' }),
    );
  });
  const panel = document.createElement('section');
  panel.className = 'card';
  panel.style.marginBottom = '24px';
  panel.innerHTML = `<div class="heading"><div><h2>Voice control</h2><small>Click to speak one command</small></div><button class="primary" id="speak" aria-pressed="false">🎙 Speak command</button></div><label for="voice-target">Default screen when you don’t name one</label><select id="voice-target" style="margin-top:10px;padding:12px;background:#0e1623;color:white;border:1px solid #344661;border-radius:10px;font:inherit"><option value="top">Top TV</option><option value="bottom">Bottom TV</option><option value="both">Both TVs</option></select><p>Say “command center power on” to wake both TVs, or “command center power down” to put both into standby. These two phrases always target both TVs. Say “command center night mode” to set Top TV volume to 0 and play a random saved video, and set Bottom TV volume to 10 and play a random recommendation. Other commands include “pause both TVs”, “open YouTube on bottom”, and “open Netflix on top TV”. Installed apps only; an unrecognized app may need its Android package name.</p><div id="voice-state" role="status" aria-live="polite">Ready to listen.</div><p>New: “turn both TVs off in 45 minutes”, “cancel all sleep timers”, “run routine Quiet mode”, or “play a random video from my birds saved bin on top TV”. Create routines and categories below.</p><p style="font-size:13px">Listens only after you click. Speech recognition may send audio to your browser’s speech service. If this browser cannot use the microphone, open this same address in Chrome.</p><details><summary>Type a command instead</summary><form id="voice-form"><label for="voice-text">Command</label><input id="voice-text" placeholder="Pause both TVs" required maxlength="500"><button style="margin-top:10px">Send command</button></form></details>`;
  document.querySelector('#cards').before(panel);
  const aiLabel = document.createElement('label');
  aiLabel.style.marginTop = '14px';
  aiLabel.innerHTML =
    '<input id="ai-enabled" type="checkbox" checked style="width:auto;margin-right:8px"> Use ChatGPT for flexible requests';
  panel.querySelector('#voice-target').after(aiLabel);
  const aiHelp = document.createElement('p');
  aiHelp.textContent =
    'Try “put birds on the top TV and UFC on the bottom,” or “pause the upper screen and make the bottom TV quieter.” Flexible requests send your transcript to the selected ChatGPT model and count toward your plan usage. Simple recognized commands stay local.';
  aiLabel.after(aiHelp);
  const mirrorHelp = document.createElement('p');
  mirrorHelp.textContent =
    'Mirroring: say “mirror my computer on the top TV” or “mirror my computer on the bottom TV.” Unnamed mirroring commands use Bottom TV. Stella prepares the TV receiver. On your Windows PC, press Win + K and select the TV to connect; a Windows-host controller can open Cast automatically. Stop mirroring gives the manual Disconnect step on the source PC.';
  aiHelp.after(mirrorHelp);
  const volumeHelp = document.createElement('p');
  volumeHelp.textContent =
    'Quality: say “set YouTube to max quality on top TV” or “set both TVs quality to maximum” for the current videos. Exact volume (0–100): “set TV to 10” uses your default screen. Or say “set bottom TV volume to 10” or “set both TVs volume to 10.” The level is verified on the TV.';
  mirrorHelp.after(volumeHelp);
  const recommendedHelp = document.createElement('p');
  recommendedHelp.textContent =
    'Your YouTube feed: “show my recommendations on bottom TV,” “play the first recommended video,” or “play the cops video from my recommendations.” Say “play a YouTube video off my recommendations on bottom TV” to randomly choose a position from 1–10. Title matching uses the first two fully visible cards.';
  volumeHelp.after(recommendedHelp);
  const mic = document.querySelector('#speak'),
    state = document.querySelector('#voice-state'),
    target = document.querySelector('#voice-target');
  let recognition = null,
    listening = false,
    busy = 0,
    timer = null;
  function stellaState(data) {
    state.textContent = data.canceled
      ? 'Ready to listen.'
      : data.liveUnavailable
        ? 'Stella couldn’t verify live information. See her reply below.'
        : data.kind === 'clarify'
          ? 'Stella has a question below.'
          : data.kind === 'command'
            ? 'Device request finished. See the result below.'
            : 'Stella answered below.';
  }
  async function execute(text) {
    busy++;
    window.Stella?.begin(text);
    try {
      if (window.Stella?.shouldHandle(text)) {
        const data = await window.Stella.request(text);
        stellaState(data);
        return;
      }
      let cmd;
      try {
        cmd = window.CC?.context
          ? window.CC.context.resolve(text, target.value)
          : parseVoice(text, target.value);
      } catch (localError) {
        if (localError.clarification) throw localError;
        if (window.Stella) {
          const data = await window.Stella.request(text);
          stellaState(data);
          return;
        }
        if (!document.querySelector('#ai-enabled').checked) throw localError;
        const model = document.querySelector('#chat-model')?.value;
        if (!model)
          throw Error('Connect your ChatGPT account and select a model to use flexible requests.');
        state.textContent = `Heard: “${text}” · ChatGPT is interpreting your request…`;
        const response = await fetch('/api/ai/command', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            text,
            defaultTv: window.CC?.context.current()?.tv || target.value,
            model,
          }),
        });
        const data = await response.json();
        if (!response.ok) throw Error(data.error || 'AI command failed.');
        state.textContent =
          `Heard: “${text}” · ${data.message}` +
          (data.results.length
            ? ' ' +
              data.results
                .map(
                  (x) =>
                    `${x.tv} TV: ${x.ok ? x.message || (x.title ? 'opened ' + x.title : x.action + (x.count > 1 ? ' ×' + x.count : '')) : x.error}`,
                )
                .join(' · ')
            : '');
        return;
      }
      state.textContent = `Heard: “${text}” · Sending to ${cmd.tv === 'both' ? 'both TVs' : cmd.tv + ' TV'}…`;
      const r = await fetch('/api/command', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...cmd, stellaSession: window.Stella?.sessionId, utterance: text }),
      });
      const data = await r.json();
      if (!r.ok) throw Error(data.error || 'Command failed');
      state.textContent = `Heard: “${text}” · ` + window.CC.summary(data);
    } catch (e) {
      state.textContent = `Heard: “${text}” · ${e.message}`;
      window.Stella?.fail(e.message);
    } finally {
      busy--;
      mic.disabled = !(window.SpeechRecognition || window.webkitSpeechRecognition);
    }
  }
  window.CC.executeVoice = execute;
  document.querySelector('#voice-form').onsubmit = (e) => {
    e.preventDefault();
    execute(document.querySelector('#voice-text').value);
  };
  const Speech = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!Speech) {
    mic.disabled = true;
    state.textContent =
      'Speech recognition is unavailable in this browser. Try this address in a browser with speech support, or type a command below.';
  } else {
    mic.onclick = () => {
      if (listening) {
        recognition.abort();
        return;
      }
      window.CC?.prepareAudio();
      recognition = new Speech();
      recognition.lang = 'en-US';
      recognition.continuous = false;
      recognition.interimResults = false;
      recognition.maxAlternatives = 1;
      let received = false,
        failed = false;
      recognition.onstart = () => {
        window.StellaActivity?.set('microphone', {
          state: 'listening',
          label: 'Listening for your command.',
        });
        window.StellaMusicFocus?.('push-to-talk', true);
        listening = true;
        window.CC?.listeningTone();
        mic.textContent = '■ Cancel listening';
        mic.setAttribute('aria-pressed', 'true');
        state.textContent = 'Listening… say one command.';
        timer = setTimeout(() => recognition.abort(), 12000);
      };
      recognition.onresult = (e) => {
        if (received) return;
        received = true;
        const result = e.results[0];
        if (result.isFinal) {
          recognition.stop();
          execute(result[0].transcript);
        }
      };
      recognition.onerror = (e) => {
        failed = true;
        const messages = {
          'not-allowed':
            'Microphone access was denied. Allow the microphone for this page, or open this address in Chrome.',
          'service-not-allowed':
            'This browser cannot use its speech service. Open this dashboard in Chrome.',
          'audio-capture': 'No microphone was found. Check your Windows microphone settings.',
          network:
            'The browser speech service could not connect. Check your internet connection or try Chrome.',
          'no-speech': 'No speech detected. Click Speak command and try again.',
          aborted: 'Listening canceled.',
        };
        state.textContent = messages[e.error] || 'Speech recognition failed: ' + e.error;
      };
      recognition.onend = () => {
        window.StellaActivity?.clear('microphone');
        window.StellaMusicFocus?.('push-to-talk', false);
        clearTimeout(timer);
        listening = false;
        mic.textContent = '🎙 Speak command';
        mic.setAttribute('aria-pressed', 'false');
        if (!received && !failed)
          state.textContent = 'No command heard. Click Speak command to try again.';
      };
      try {
        recognition.start();
      } catch (e) {
        state.textContent = 'Could not start microphone: ' + e.message;
      }
    };
  }
  window.addEventListener('pagehide', () => {
    clearTimeout(timer);
    recognition?.abort();
  });
}
