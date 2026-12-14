const { parseMusicRequest } = require('./music-commands.js');
const { parseVoice, parseYouTubeSearch } = require('./voice.js');
const { validatePlan } = require('./ai-controls.cjs');
const { commandReply, summarizeResults } = require('./stella-results.js');
function socialReply(text, name = '') {
  const s = String(text)
    .trim()
    .replace(/[.!?,]+$/, '')
    .replace(/^(?:hey )?stella[, ]+/i, '')
    .replace(/[, ]+stella$/i, '');
  return /^(?:(?:okay|ok|great|perfect)[, ]+)?(?:thank you(?: very much)?|thanks(?: a lot)?|much appreciated)$/i.test(
    s,
  )
    ? 'You’re welcome' + (name ? ', ' + name : '') + '.'
    : null;
}
function splitClauses(text) {
  if (typeof text !== 'string' || text.length > 1500) return [];
  const separator =
    /(?:,\s*(?:(?:and\s+)?then\s+|and\s+)?|\s+(?:and\s+then|and|then|also)\s+)(?=(?:(?:please|can you|could you|would you)\s+)?(?:turn|switch|power|wake|pause|resume|unpause|continue|play|put on|stop|open|launch|start|set|make|mute|unmute|skip|shuffle|queue|add|search|find|show|pull up|run|lower|raise|enable|disable|cancel|tell|explain|what|why|how)\b)/giy;
  const parts = [];
  let start = 0,
    quote = null;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quote) {
      if (c === quote && text[i - 1] !== '\\') quote = null;
      continue;
    }
    if (c === '"' || c === '“') {
      quote = c === '“' ? '”' : '"';
      continue;
    }
    separator.lastIndex = i;
    const match = separator.exec(text);
    if (match) {
      parts.push(text.slice(start, i).trim());
      i = separator.lastIndex - 1;
      start = separator.lastIndex;
    }
  }
  parts.push(text.slice(start).trim());
  return parts.filter(Boolean);
}
function mixedParts(text) {
  const parts = splitClauses(text);
  if (parts.length < 2) return null;
  const items = parts.map((text) => ({ text, music: parseMusicRequest(text) }));
  return items.some((p) => p.music) && items.some((p) => !p.music) ? items : null;
}
async function prepareMixedRequest(
  text,
  { defaultTv = 'top', planDevice, resolveGame, getRoutine, availableRoutines = [], signal } = {},
) {
  const parts = mixedParts(text);
  if (!parts) return null;
  const clarify = (reply) => ({ kind: 'clarify', reply, results: [] });
  if (parts.length > 10)
    return { clarification: clarify('Please use no more than ten actions in one request.') };
  const prepared = [];
  let target = defaultTv,
    total = 0,
    steps = 0;
  for (const part of parts) {
    signal?.throwIfAborted();
    if (part.music) {
      if (part.music.action === 'status')
        return {
          clarification: clarify('Please ask music-status questions separately from actions.'),
        };
      if (
        part.music.action === 'volume' &&
        (!Number.isInteger(part.music.value) || part.music.value < 0 || part.music.value > 100)
      )
        return { clarification: clarify('Set music volume from 0 to 100. Nothing was changed.') };
      prepared.push({ kind: 'music', text: part.text, command: part.music });
      total++;
      steps++;
      if (total > 20 || steps > 10)
        return {
          clarification: clarify(
            'That request has too many actions. Please use a shorter sequence. Nothing was changed.',
          ),
        };
      continue;
    }
    let plan, cmd;
    try {
      cmd =
        require('./routines.cjs').resolveRoutineRequest(part.text, availableRoutines) ||
        parseYouTubeSearch(part.text, target) ||
        resolveGame?.(part.text) ||
        parseVoice(part.text, target);
    } catch (e) {
      if (e.clarification) return { clarification: clarify(e.message) };
    }
    if (cmd && !['stopRoutine', 'clearQueue', 'stopActions', 'musicRequest'].includes(cmd.action)) {
      try {
        plan = require('./live-controls.cjs').localPlan(cmd);
      } catch {}
    }
    if (!plan) plan = validatePlan(await planDevice(part.text, target));
    if (!plan.steps.length) return { clarification: clarify(plan.message) };
    let routine;
    if (plan.steps[0]?.action === 'routineRun') {
      try {
        if (!getRoutine)
          throw Error('Saved routine definitions are unavailable. Nothing was changed.');
        routine = await getRoutine(plan.steps[0].query);
        signal?.throwIfAborted();
        plan = require('./routines.cjs').routinePlan(routine);
      } catch (e) {
        signal?.throwIfAborted();
        return { clarification: clarify(e.message) };
      }
    }
    if (plan.steps.some((s) => ['mirrorStart', 'mirrorStop'].includes(s.action)))
      return {
        clarification: clarify('Please prepare screen mirroring separately from music changes.'),
      };
    total += plan.steps.reduce((n, s) => n + s.count * (s.tv === 'both' ? 2 : 1), 0);
    steps += plan.steps.length;
    if (total > 20 || steps > 10)
      return {
        clarification: clarify(
          'That request has too many actions. Please use a shorter sequence. Nothing was changed.',
        ),
      };
    target = plan.steps.at(-1).tv;
    prepared.push({
      kind: 'device',
      text: part.text,
      plan,
      ...(routine ? { routine: { id: routine.id, name: routine.name } } : {}),
    });
  }
  return {
    prepared,
    execution: require('./plan-scheduler.cjs').orderedText(text) ? 'ordered' : 'concurrent',
    total: prepared.reduce(
      (n, p) => n + (p.plan ? p.plan.steps.reduce((m, s) => m + (s.tv === 'both' ? 2 : 1), 0) : 1),
      0,
    ),
  };
}
async function executeMixedRequest(
  sequence,
  { music, execute, signal, scope, requestId, personality = {}, onProgress } = {},
) {
  if (sequence.clarification) return sequence.clarification;
  const { compileGroups, prepareSteps, runGraph } = require('./plan-scheduler.cjs');
  const groups = sequence.prepared.map((p) =>
    p.kind === 'music'
      ? {
          steps: [
            {
              tv: 'music',
              action: 'music' + p.command.action[0].toUpperCase() + p.command.action.slice(1),
              count: 1,
              query: p.text,
            },
          ],
        }
      : {
          steps: prepareSteps(p.plan.steps, { ordered: p.plan.execution === 'ordered' }),
          ordered: p.plan.execution === 'ordered',
        },
  );
  const unpack = (rows) => rows.flatMap((r) => (r.outcome ? r.outcome.results || [] : [r]));
  const graph = await runGraph(
    compileGroups(groups, { ordered: sequence.execution === 'ordered' }),
    async (step) => {
      let outcome;
      if (step.tv === 'music')
        outcome = (await music?.request(step.query, { signal, scope })) || {
          kind: 'clarify',
          reply: 'Music is unavailable on this host.',
          results: [],
        };
      else
        outcome = await execute({ message: 'Requested device action', steps: [step] }, signal, {
          requestId,
          onProgress: () => {},
        });
      return {
        tv: step.tv,
        action: step.action,
        ok:
          outcome.kind !== 'clarify' &&
          !outcome.canceled &&
          !outcome.error &&
          !!outcome.results?.length &&
          outcome.results.every((r) => r.ok),
        confirmation: outcome.results?.every((r) => r.confirmation === 'confirmed')
          ? 'confirmed'
          : 'unverified',
        error: outcome.error || outcome.kind === 'clarify' ? outcome.reply : undefined,
        outcome,
      };
    },
    {
      signal,
      onProgress: (progress) => onProgress?.({ ...progress, results: unpack(progress.results) }),
    },
  );
  const issues = graph.results.filter((r) => r.outcome?.kind === 'clarify' || r.outcome?.error),
    results = unpack(graph.results);
  if (issues.length && results.every((r) => r.blocked)) return { ...issues[0].outcome, results };
  // Choice questions and errors remain visible even when unrelated branches finish.
  const failed = graph.results.some((r) => !r.ok),
    error = issues
      .map((r) => r.outcome.reply || r.outcome.error)
      .filter(Boolean)
      .join(' ');
  const result = {
    kind: 'command',
    mixed: true,
    results,
    canceled: graph.canceled,
    ...(error ? { error } : {}),
    message: failed
      ? 'Some actions failed; dependent actions were not run. Independent actions finished separately.'
      : 'Requested tasks finished.',
  };
  return { ...result, reply: commandReply(result, personality) + (error ? ' ' + error : '') };
}
module.exports = {
  socialReply,
  splitClauses,
  mixedParts,
  prepareMixedRequest,
  executeMixedRequest,
};
