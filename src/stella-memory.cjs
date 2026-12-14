const path = require('node:path'),
  { randomUUID } = require('node:crypto');
const { STATE, load, write } = require('./storage.cjs');
const TYPES = ['preference', 'fact', 'device', 'routine'];
const words = (s) =>
  String(s)
    .toLowerCase()
    .match(/[\p{L}\p{N}]{3,}/gu)
    ?.filter(
      (w) =>
        ![
          'the',
          'that',
          'this',
          'with',
          'from',
          'have',
          'what',
          'does',
          'please',
          'remember',
          'about',
          'your',
          'would',
          'could',
          'like',
          'stella',
        ].includes(w),
    ) || [];
function content(value, max) {
  if (
    typeof value !== 'string' ||
    !value.trim() ||
    value.trim().length > max ||
    /[\x00-\x1f]/.test(value)
  )
    throw Error('Use plain text of 1–' + max + ' characters.');
  return value.trim();
}
function createMemory({ file = path.join(STATE, 'stella-memory.json'), now = Date.now } = {}) {
  const saved = load(file, { enabled: true, entries: [] });
  let enabled = saved.enabled !== false,
    entries = saved.entries,
    revision = 0,
    forgetRevision = 0,
    forgetHandler = () => {};
  if (
    !Array.isArray(entries) ||
    entries.length > 100 ||
    entries.some((e) => !e.id || typeof e.text !== 'string')
  )
    throw Error('Invalid saved memory file. It was left unchanged.');
  const persist = () => write(file, { version: 1, enabled, entries });
  function list() {
    return {
      enabled,
      limit: 100,
      entries: entries.map((e) => ({ ...e })).sort((a, b) => b.updatedAt - a.updatedAt),
    };
  }
  function save(input) {
    if (
      !input ||
      typeof input !== 'object' ||
      Object.keys(input).some((k) => !['id', 'text', 'label', 'category'].includes(k))
    )
      throw Error('Invalid saved memory.');
    const text = content(input.text, 400),
      category = input.category || 'fact';
    if (!TYPES.includes(category)) throw Error('Choose a memory category.');
    if (
      require('./secret-filter.cjs').sensitive(text) ||
      (input.label && require('./secret-filter.cjs').sensitive(input.label))
    )
      throw Error('Keep passwords, sign-in secrets and payment details in a password manager.');
    const label = input.label ? content(input.label, 80) : text.slice(0, 70),
      existing = input.id
        ? entries.find((e) => e.id === input.id)
        : entries.find((e) => e.text.toLowerCase() === text.toLowerCase());
    if (input.id && !existing) throw Error('That memory no longer exists. Refresh the list.');
    if (!existing && entries.length >= 100)
      throw Error('Saved memory is full. Remove an item before adding another.');
    const item = {
      id: existing?.id || randomUUID(),
      label,
      text,
      category,
      createdAt: existing?.createdAt || now(),
      updatedAt: now(),
      source: 'user',
    };
    const next = existing ? entries.map((e) => (e.id === item.id ? item : e)) : [...entries, item];
    write(file, { version: 1, enabled, entries: next });
    entries = next;
    revision++;
    if (existing && existing.text !== item.text) {
      forgetRevision++;
      forgetHandler(existing.text);
    }
    return { ...item };
  }
  function remove(id) {
    if (typeof id !== 'string' || !entries.some((e) => e.id === id))
      throw Error('That memory no longer exists.');
    const next = entries.filter((e) => e.id !== id);
    write(file, { version: 1, enabled, entries: next });
    const removed = entries.find((e) => e.id === id);
    entries = next;
    revision++;
    forgetRevision++;
    forgetHandler(removed.text);
  }
  function relevant(text) {
    if (!enabled) return [];
    const query = new Set(words(text));
    return entries
      .map((e) => ({
        e,
        score:
          words(e.label + ' ' + e.text).filter((w) => query.has(w)).length * 3 +
          (e.category === 'preference' ? 1 : 0),
      }))
      .filter((x) => x.score > 0)
      .sort((a, b) => b.score - a.score || b.e.updatedAt - a.e.updatedAt)
      .slice(0, 8)
      .map(({ e }) => ({ ...e }));
  }
  function handle(text) {
    const s = String(text)
      .replace(/^(?:hey\s+)?stella\b[,!:.?\s]*/i, '')
      .trim();
    if (
      /^(?:what (?:do you|have you) remember(?: about me)?|show (?:my |your )?(?:saved |long[ -]term )?memor(?:y|ies)|list (?:my |your )?memor(?:y|ies))[?!.]*$/i.test(
        s,
      )
    )
      return {
        operation: 'list',
        reply: entries.length
          ? 'I have ' +
            entries.length +
            ' saved ' +
            (entries.length === 1 ? 'memory' : 'memories') +
            '. ' +
            entries
              .slice(0, 5)
              .map((e) => e.text)
              .join(' ') +
            (entries.length > 5 ? ' You can review the full list in Saved memory.' : '')
          : 'I don’t have any saved memories yet. Say “remember that…” to add one.',
      };
    const add = /^(?:please )?remember (?:that )?([\s\S]+)$/i.exec(s);
    if (add) {
      const item = save({
        text: add[1],
        category: /\b(favorite|prefer|enjoy|love|like|usual)\b/i.test(add[1])
          ? 'preference'
          : 'fact',
      });
      return { operation: 'save', id: item.id, reply: 'I’ll remember that: ' + item.text };
    }
    const forget =
      /^(?:please )?forget (?:the (?:saved )?memory (?:that |about )?|that )?(.+?)\s*[.!?]*$/i.exec(
        s,
      );
    if (forget) {
      const query = forget[1].trim();
      if (/^(?:everything|all|all (?:saved )?memor(?:y|ies))$/i.test(query))
        return {
          operation: 'clarify',
          reply:
            'Use Delete all saved memories in Saved memory settings to clear the whole list. This keeps your personality settings separate.',
        };
      const matches = entries.filter(
        (e) =>
          e.id === query ||
          e.text.toLowerCase() === query.toLowerCase() ||
          e.label.toLowerCase() === query.toLowerCase(),
      );
      const candidates = matches.length
        ? matches
        : entries.filter(
            (e) =>
              e.text.toLowerCase().includes(query.toLowerCase()) ||
              e.label.toLowerCase().includes(query.toLowerCase()),
          );
      if (candidates.length !== 1)
        return {
          operation: 'clarify',
          reply: candidates.length
            ? 'More than one memory matches. Please choose the item in Saved memory settings.'
            : 'I couldn’t find a saved memory matching that. You can review the list in Saved memory settings.',
        };
      remove(candidates[0].id);
      return {
        operation: 'remove',
        id: candidates[0].id,
        reply: 'That saved memory has been deleted.',
      };
    }
    return null;
  }
  return {
    list,
    save,
    remove,
    relevant,
    handle,
    revision: () => revision,
    forgetRevision: () => forgetRevision,
    onForget(fn) {
      forgetHandler = fn;
    },
    configure(value) {
      if (typeof value !== 'boolean') throw Error('Choose whether saved memory is enabled.');
      write(file, { version: 1, enabled: value, entries });
      enabled = value;
      revision++;
      forgetRevision++;
      return list();
    },
    clear() {
      const old = entries;
      write(file, { version: 1, enabled, entries: [] });
      entries = [];
      revision++;
      forgetRevision++;
      for (const e of old) forgetHandler(e.text);
      return list();
    },
  };
}
module.exports = { createMemory };
