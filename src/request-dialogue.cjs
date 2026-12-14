// Session-only clarification state. Historical conversations never seed this state.
const { volumeNumber, isStopCommand } = require('./voice.js');
const { repairAlsoLeadIn } = require('./music-commands.js');
const normalize = (text) =>
  String(text || '')
    .toLowerCase()
    .replace(/[’']/g, "'")
    .replace(/[^a-z0-9' ]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
const polite = (text) =>
  normalize(text)
    .replace(/^(?:hey )?stella\s+/, '')
    .replace(/^(?:(?:can|could|would) you(?: please)?|please)\s+/, '')
    .replace(/\s+please$/, '');
function targetReply(text) {
  const s = polite(text)
    .replace(/^(?:yes |yeah |use |on |for |i mean |i meant |the )+/, '')
    .replace(/\b(?:the|one|ones|tv|tvs|television|televisions|screen|screens|please)\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (
    /^(?:both|both of them|all|all of them|top and bottom|bottom and top|upper and lower|lower and upper|command center)$/.test(
      s,
    )
  )
    return 'both TVs';
  if (/^(?:top|upper)$/.test(s)) return 'top TV';
  if (/^(?:bottom|lower)$/.test(s)) return 'bottom TV';
  if (/^(?:xbox|xbox series x|console)$/.test(s)) return 'Xbox';
  if (/^(?:music|apple music|speakers|stella speakers speakers)$/.test(s)) return 'music';
  return null;
}
function directive(text) {
  return (
    /^(?:turn|power|switch|wake|pause|resume|play|stop|open|launch|start|set|make|mute|skip|show|put|change|select|lower|raise|run|enable|disable)\b/.test(
      polite(text),
    ) &&
    !/\b(?:if|how|why|explain|describe|hypothetical|example|pretend|don't|dont|do not|never|except|instead of)\b/.test(
      polite(text),
    )
  );
}
function appReply(text, p) {
  const s = polite(text),
    choice = /^(?:(?:option|number|app) )?(one|two|three|[1-9]|1[0-9]|20)$/.exec(s);
  if (choice) {
    const n = { one: 1, two: 2, three: 3 }[choice[1]] || Number(choice[1]);
    return p.packages[n - 1] || null;
  }
  if (
    directive(text) ||
    /\b(?:don't|dont|do not|never|if|when|why|how|what|and|then|instead)\b/.test(s) ||
    s.length > 120
  )
    return null;
  try {
    return require('./apps.cjs').choosePackage(p.packages, String(text).trim());
  } catch (e) {
    if (e.code === 'APP_AMBIGUOUS') return String(text).trim();
    return null;
  }
}
function slot(question) {
  const q = normalize(question);
  if (!/\b(?:which|what|where|how (?:much|loud)|name|choose|specify|tell me)\b/.test(q))
    return null;
  if (/\b(?:hdmi|input|port|source)\b/.test(q)) return 'input';
  if (/\b(?:volume|level|percent|percentage|loud)\b/.test(q)) return 'volume';
  if (/\bwhich (?:one|ones)\b/.test(q)) return 'target';
  if (
    /\b(?:device|tv|tvs|television|televisions|screen|screens|xbox|console)\b/.test(q) &&
    !/\b(?:what (?:would you like|do you want).*do|which action|what action)\b/.test(q)
  )
    return 'target';
  if (/\b(?:what (?:would you like|do you want).*do|which action|what action)\b/.test(q))
    return 'action';
  return null;
}
function createRequestDialogue({ now = Date.now, ttl = 90000 } = {}) {
  let pending = null,
    seenTurn = 0,
    seenSequence = 0;
  const finished = new Set();
  function clear(through = Infinity) {
    if (pending && pending.turnId > through) return;
    if (pending?.turnId) finished.add(pending.turnId);
    pending = null;
    while (finished.size > 40) finished.delete(finished.values().next().value);
  }
  function current() {
    if (pending && now() - pending.at > ttl) clear();
    return pending ? { ...pending } : null;
  }
  function note(request, result, turnId = 0) {
    if (turnId && turnId < seenTurn) return;
    if (
      result?.kind === 'clarify' &&
      result.musicConfirmation === 'stopAfterCurrent' &&
      require('./music-commands.js').isDeferredMusicRequest(request)
    ) {
      pending = {
        request: String(request).slice(0, 1500),
        field: 'music_stop',
        question: result.reply,
        turnId,
        at: now(),
      };
      return;
    }
    const app = result?.appChoice;
    if (
      result?.kind === 'clarify' &&
      app &&
      ['top', 'bottom'].includes(app.tv) &&
      Array.isArray(app.packages) &&
      app.packages.length > 1 &&
      app.packages.length <= 20 &&
      app.packages.every((p) => /^[A-Za-z0-9_]+(?:\.[A-Za-z0-9_]+)+$/.test(p))
    ) {
      pending = {
        request: String(request).slice(0, 1500),
        field: 'app',
        tv: app.tv,
        packages: [...app.packages],
        question: 'Which installed app did you mean?',
        turnId,
        at: now(),
      };
      return;
    }
    if (result?.kind !== 'clarify' || result.canceled || result.error || result.results?.length) {
      if (result?.kind === 'command' || result?.canceled || result?.error) clear(turnId);
      return;
    }
    const question = result.reply || result.plan?.message || '',
      field = slot(question);
    if (field && (directive(request) || (field === 'action' && targetReply(request))))
      pending = {
        request: String(request).slice(0, 1500),
        question: String(question).slice(0, 500),
        field,
        turnId,
        at: now(),
      };
  }
  function observe(turn) {
    if (
      !turn ||
      !Number.isInteger(turn.turnId) ||
      turn.turnId < 1 ||
      turn.turnId > 1000 ||
      !Number.isInteger(turn.sequence) ||
      turn.sequence < 1 ||
      turn.sequence > 10000 ||
      typeof turn.user !== 'string' ||
      !turn.user.trim() ||
      turn.user.length > 1500 ||
      typeof turn.assistant !== 'string' ||
      turn.assistant.length > 4000 ||
      typeof turn.interrupted !== 'boolean'
    )
      return false;
    if (
      turn.turnId < seenTurn ||
      (turn.turnId === seenTurn && turn.sequence <= seenSequence) ||
      finished.has(turn.turnId)
    )
      return false;
    if (
      Number.isFinite(turn.completedAt) &&
      (now() - turn.completedAt > ttl || turn.completedAt - now() > 5000)
    )
      return false;
    seenTurn = turn.turnId;
    seenSequence = turn.sequence;
    if (isStopCommand(turn.user)) {
      clear();
      return true;
    }
    if (['app', 'music_stop'].includes(current()?.field) && pending.turnId === turn.turnId)
      return true;
    const p = current(),
      answer = polite(turn.user),
      number = volumeNumber(
        answer
          .replace(/^(?:to |at |hdmi\s*|input\s*|port\s*)/, '')
          .replace(/ (?:percent|percentage)$/, ''),
      );
    if (p && turn.turnId > p.turnId) {
      const fits =
        p.field === 'music_stop'
          ? /^(?:yes|yes please|yeah|yep|correct|that's right)$/.test(answer)
          : p.field === 'app'
            ? !!appReply(turn.user, p)
            : p.field === 'target'
              ? !!targetReply(turn.user)
              : p.field === 'action'
                ? directive(turn.user)
                : p.field === 'volume'
                  ? Number.isInteger(number) && number >= 0 && number <= 100
                  : p.field === 'input'
                    ? [1, 2, 3].includes(number)
                    : false;
      if (!fits) clear();
    }
    // Never infer a request from Stella's words; only her question supplies a slot.
    if (!turn.interrupted)
      note(turn.user, { kind: 'clarify', reply: turn.assistant, results: [] }, turn.turnId);
    return true;
  }
  function resolve(text, { turnId = 0, previousTurn } = {}) {
    if (previousTurn && previousTurn.turnId < turnId) observe(previousTurn);
    text = repairAlsoLeadIn(text);
    if (isStopCommand(text)) {
      clear();
      return { text };
    }
    const p = current();
    if (!p || (turnId && p.turnId >= turnId)) return { text };
    let combined = null;
    const answer = polite(text);
    if (p.field === 'music_stop') {
      if (/^(?:yes|yes please|yeah|yep|correct|that's right)$/.test(answer))
        combined = 'stop music after this song';
    } else if (p.field === 'app') {
      const name = appReply(text, p);
      if (name) combined = 'open ' + name + ' on ' + p.tv + ' TV';
    } else if (p.field === 'target') {
      const target = targetReply(text);
      if (target) {
        const request = polite(p.request)
          .replace(/\b(?:it|them|that|this|device|television|tv|screen)\b/g, ' ')
          .replace(/\b(?:the|my)\s+(?:command center)\b/g, ' ')
          .replace(/\s+/g, ' ')
          .trim()
          .replace(/\s+(?:on|to|for|at)$/, '');
        // Keep the command's power verb intact: "turn on" must not become "turn".
        const base =
          /^(?:turn|power|switch)\s*$/.test(request) && /\bon\b/.test(polite(p.request))
            ? request + ' on'
            : request;
        combined =
          target === 'music' && require('./music-commands.js').parseMusicRequest(p.request)
            ? p.request
            : base + ' ' + target;
      }
    } else if (p.field === 'action') {
      const target = targetReply(p.request);
      if (target && directive(text) && !/\b(?:top|upper|bottom|lower|both|all|xbox)\b/.test(answer))
        combined =
          answer
            .replace(/\b(?:it|them|that|the tvs|the tv)\b/g, ' ')
            .replace(/\s+/g, ' ')
            .trim() +
          ' ' +
          target;
    } else if (
      p.field === 'volume' &&
      !/\b(?:down|up|quieter|louder|raise|lower|reduce|increase|decrease)\b/.test(
        normalize(p.request),
      )
    ) {
      const value = volumeNumber(
        answer.replace(/^(?:to |at )/, '').replace(/ (?:percent|percentage)$/, ''),
      );
      if (Number.isInteger(value) && value >= 0 && value <= 100) {
        const request = normalize(p.request),
          target =
            /\bboth\b/.test(request) || /\btop\b.*\bbottom\b/.test(request)
              ? 'both TVs'
              : /\b(top|upper)\b/.test(request)
                ? 'top TV'
                : /\b(bottom|lower)\b/.test(request)
                  ? 'bottom TV'
                  : null;
        combined = 'set volume to ' + value + (target ? ' on ' + target : '');
      }
    } else if (p.field === 'input') {
      const value = answer.replace(/^(?:hdmi\s*|input\s*|port\s*)/, '');
      const n = volumeNumber(value);
      if ([1, 2, 3].includes(n) && /\b(?:hdmi|input|source|port)\b/i.test(p.request))
        combined = p.request.replace(
          /\b(?:hdmi|input|source|port)(?:\s*(?:one|two|three|[1-3]))?\b/i,
          'HDMI ' + n,
        );
    }
    if (combined) {
      clear();
      return {
        text: combined,
        clarification: { request: p.request, question: p.question, answer: text },
      };
    }
    // A new full request or unrelated remark cannot resurrect the old request later.
    clear();
    return { text };
  }
  function finish(turnId, result) {
    if (turnId && result?.kind !== 'clarify') {
      finished.add(turnId);
      while (finished.size > 40) finished.delete(finished.values().next().value);
      clear(turnId);
    }
  }
  return { resolve, note, observe, finish, current, clear };
}
module.exports = { createRequestDialogue, targetReply };
