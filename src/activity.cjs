const path = require('node:path');
const { STATE, load, write } = require('./storage.cjs');
function createActivity({ file = path.join(STATE, 'activity.json'), now = Date.now } = {}) {
  const keepHistory = process.env.STELLA_PERSIST_DIAGNOSTICS === '1';
  let entries = keepHistory ? load(file, []) : [];
  if (!Array.isArray(entries)) throw Error('Invalid activity file.');
  entries = entries.map((e) => ({
    ...e,
    message: require('./secret-filter.cjs').diagnosticText(e.message),
  }));
  function add({ tv = 'system', action, source = 'system', outcome, message, requestId }) {
    const item = {
      id: require('node:crypto').randomUUID(),
      time: now(),
      tv,
      action: String(action).slice(0, 80),
      source: require('./secret-filter.cjs').diagnosticText(source).slice(0, 100),
      outcome,
      message: require('./secret-filter.cjs').diagnosticText(message).slice(0, 500),
      ...(requestId ? { requestId: String(requestId).slice(0, 80) } : {}),
    };
    entries.push(item);
    entries = entries.slice(-1000);
    if (keepHistory) write(file, entries);
    return item;
  }
  return {
    add,
    list: ({ tv, limit = 100 } = {}) =>
      entries
        .filter((e) => !tv || e.tv === tv)
        .slice(-Math.min(1000, Math.max(1, Number(limit) || 100)))
        .reverse(),
  };
}
module.exports = { createActivity };
