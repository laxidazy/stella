const path = require('node:path'),
  { randomUUID } = require('node:crypto');
const { STATE, load, write } = require('./storage.cjs');
const redact = (value) => require('./secret-filter.cjs').diagnosticText(value).slice(0, 600);
function safe(value, depth = 0) {
  if (depth > 5) return '[truncated]';
  if (typeof value === 'string') return redact(value);
  if (value === null || typeof value === 'number' || typeof value === 'boolean') return value;
  if (Array.isArray(value)) return value.slice(0, 40).map((v) => safe(v, depth + 1));
  if (value && typeof value === 'object')
    return Object.fromEntries(
      Object.entries(value)
        .filter(
          ([k]) =>
            !/(token|password|passcode|api[_-]?key|authorization|cookie|secret|headers|conversation|savedMemories|audio)/i.test(
              k,
            ),
        )
        .slice(0, 20)
        .map(([k, v]) => [k, safe(v, depth + 1)]),
    );
  return undefined;
}
function createDiagnostics({
  file = path.join(STATE, 'stella-diagnostics.json'),
  now = Date.now,
} = {}) {
  const keepHistory = process.env.STELLA_PERSIST_DIAGNOSTICS === '1';
  let entries = keepHistory ? load(file, []) : [],
    warning = null;
  if (!Array.isArray(entries)) throw Error('Invalid diagnostics file. It was left unchanged.');
  const scrub = (v) =>
    typeof v === 'string'
      ? require('./secret-filter.cjs').diagnosticText(v)
      : Array.isArray(v)
        ? v.map(scrub)
        : v && typeof v === 'object'
          ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, scrub(x)]))
          : v;
  entries = scrub(entries);
  const prune = () => {
    entries = entries.filter((e) => e.startedAt > now() - 7 * 86400000).slice(-200);
  };
  function persist() {
    prune();
    if (!keepHistory) return;
    try {
      write(file, entries);
      warning = null;
    } catch {
      warning =
        'Diagnostics could not be saved on this host. The current in-memory entries are still available.';
    }
  }
  for (const entry of entries)
    if (entry.state === 'running') {
      entry.state = 'interrupted';
      entry.finishedAt = now();
      entry.events.push({
        stage: 'interrupted',
        time: now(),
        reason:
          'Host restarted before this request finished. Commands already sent may remain in effect.',
      });
    }
  persist();
  function eventData(data) {
    if (keepHistory) return safe(data);
    // Even in RAM, avoid duplicating raw conversation text when history is off.
    return Object.fromEntries(
      Object.entries(safe(data) || {}).filter(
        ([key, value]) =>
          [
            'tv',
            'action',
            'kind',
            'outcome',
            'elapsedMs',
            'ok',
            'steps',
            'timeoutMs',
            'confirmation',
          ].includes(key) && ['number', 'boolean', 'string'].includes(typeof value),
      ),
    );
  }
  function event(id, stage, data = {}) {
    const entry = entries.find((e) => e.id === id);
    if (!entry || entry.state !== 'running') return false;
    entry.events.push({
      stage,
      time: now(),
      elapsedMs: Math.max(0, now() - entry.startedAt),
      ...eventData(data),
    });
    if (entry.events.length > 80) entry.events.splice(4, entry.events.length - 80);
    persist();
    return true;
  }
  function start({ source = 'stella', model } = {}) {
    const entry = {
      id: randomUUID(),
      startedAt: now(),
      source,
      model: typeof model === 'string' ? model.slice(0, 80) : undefined,
      state: 'running',
      events: [],
    };
    entries.push(entry);
    persist();
    let finished = false;
    return {
      id: entry.id,
      event(stage, data = {}) {
        if (!finished) event(entry.id, stage, data);
      },
      finish(state = 'completed', data = {}) {
        if (finished) return;
        entry.state = state;
        entry.finishedAt = now();
        entry.elapsedMs = Math.max(0, now() - entry.startedAt);
        entry.events.push({ stage: state, time: now(), ...eventData(data) });
        finished = true;
        persist();
      },
    };
  }
  return {
    start,
    event,
    status() {
      prune();
      return {
        active: entries
          .filter((e) => e.state === 'running')
          .map((e) => ({
            id: e.id,
            source: e.source,
            stage: e.events.at(-1)?.stage || 'thinking',
            detail: e.events.at(-1)?.detail || '',
            label: e.events.find((v) => v.request)?.request || 'Preparing a reply',
            startedAt: e.startedAt,
            elapsedMs: Math.max(0, now() - e.startedAt),
          })),
        recent: entries
          .filter((e) => e.state !== 'running')
          .slice(-3)
          .reverse()
          .map((e) => ({
            id: e.id,
            state: e.state,
            finishedAt: e.finishedAt,
            elapsedMs: e.elapsedMs,
          })),
      };
    },
    list() {
      prune();
      return {
        persistent: keepHistory,
        retentionDays: 7,
        limit: 200,
        warning,
        entries: structuredClone(entries).reverse(),
      };
    },
    clear() {
      entries = [];
      if (!keepHistory && require('node:fs').existsSync(file)) write(file, []);
      persist();
      return this.list();
    },
  };
}
module.exports = { createDiagnostics, redact, sanitize: safe };
