// Per-session, single-use retries. Never replay toggles, relative changes, or whole routines.
const allowed = new Set([
  'youtube',
  'appOpen',
  'powerOn',
  'powerDown',
  'xboxPowerOn',
  'xboxPowerDown',
  'volumeSet',
  'inputSet',
  'home',
  'pause',
  'play',
  'youtubeSearch',
]);
const key = (r) => (r.action?.startsWith('xbox') ? 'xbox' : r.tv);
function createRetries(now = Date.now) {
  const failed = new Map(),
    latest = new Map();
  let last;
  function record(result, plan, turn, text) {
    if (!result || result.canceled || result.kind !== 'command') return;
    const rows = result.results || [],
      steps = plan?.steps || result.plan?.steps || [];
    const seen = new Set();
    for (const row of rows) {
      const id = key(row);
      if (id === 'music' && turn >= (latest.get(id) || 0)) {
        latest.set(id, turn);
        failed.delete(id);
        const cmd = require('./music-commands.js').parseMusicRequest(text);
        if (
          !result.mixed &&
          result.music &&
          cmd &&
          ['pause', 'resume', 'stop', 'play'].includes(cmd.action) &&
          !row.canceled &&
          (!row.ok ||
            row.confirmation === 'unverified' ||
            (row.confirmation === 'requested' && cmd.action !== 'play'))
        ) {
          failed.set(id, { musicText: text, time: now(), turn });
        }
        continue;
      }
      if (!['top', 'bottom', 'xbox'].includes(id) || turn < (latest.get(id) || 0)) continue;
      latest.set(id, turn);
      if (!seen.has(id)) {
        seen.add(id);
        failed.delete(id);
      }
      if (row.skipped || row.canceled || row.blocked || !allowed.has(row.action)) continue;
      const matches = steps.filter(
        (s) => s.action === row.action && (s.tv === row.tv || s.tv === 'both'),
      );
      if (matches.length > 1) continue;
      const step = {
        tv: row.tv,
        action: row.action,
        count: 1,
        query: matches[0]?.query ?? row.query ?? '',
      };
      if (row.ok === false || row.confirmation === 'unverified') {
        if (/cancel|stopped by|authorization|sign.in required/i.test(row.error || '')) continue;
        failed.set(id, { step, time: now(), turn });
      }
      if (id !== 'xbox' && row.ok && (!last || turn >= last.turn))
        last = { step, turn, time: now() };
    }
  }
  function resolve(text) {
    const s = String(text)
      .toLowerCase()
      .replace(/[.,!?]/g, '')
      .trim()
      .replace(/^(?:hey )?stella /, '')
      .replace(/^(?:(?:could|can|would) you (?:please )?|please )/, '')
      .replace(/ please$/, '');
    const match =
      /^(?:try (?:it |that )?again|give (?:it|that) another (?:shot|try)|retry|try)(?: (?:just )?(?:the )?(xbox|music|top(?: tv)?|bottom(?: tv)?|other (?:tv|one))(?: again)?)?$/.exec(
        s,
      );
    const to = s.match(/^(?:actually )?(?:do (?:it|that) on )?(?:the )?(top|bottom) (?:one|tv)$/);
    const other =
      !!(to && s.startsWith('actually') && last) ||
      /^(?:actually )?(?:(?:do (?:it|that) )?on )?(?:the )?other (?:one|tv)$/.test(s) ||
      match?.[1]?.startsWith('other');
    if (!other && (!match || s === 'try')) return null;
    for (const [k, v] of failed) if (now() - v.time > 120000) failed.delete(k);
    const ask = (reply) => ({ reply });
    let step;
    if (other) {
      const items = [...failed.values()].filter((v) => v.step && !v.step.action.startsWith('xbox'));
      const prev = items.length === 1 && (!last || items[0].turn > last.turn) ? items[0] : last;
      if (
        items.length > 1 ||
        !prev ||
        now() - prev.time > 90000 ||
        !['youtube', 'appOpen', 'home', 'pause', 'play', 'youtubeSearch'].includes(prev.step.action)
      )
        return ask('Which action and TV should I use?');
      step = { ...prev.step, tv: to ? to[1] : prev.step.tv === 'top' ? 'bottom' : 'top' };
    } else {
      const id = match[1]?.split(' ')[0];
      if (!id && failed.size > 1)
        return ask(
          'Which failed device should I retry? Say retry Xbox, retry music, retry top TV, or retry bottom TV.',
        );
      const candidate = id ? failed.get(id) : [...failed.values()][0];
      if (!candidate)
        return ask('I have no recent failed action I can safely repeat. What should I try?');
      if (candidate.musicText) {
        failed.delete('music');
        return { musicText: candidate.musicText };
      }
      step = candidate.step;
    }
    try {
      const plan = require('./ai-controls.cjs').validatePlan({
        message: 'Retry selected action',
        steps: [step],
      });
      if (!other) failed.delete(key(step));
      return { plan };
    } catch {
      return ask('Please repeat the action and its target.');
    }
  }
  return {
    record,
    resolve,
    clear() {
      last = null;
      failed.clear();
      latest.clear();
    },
  };
}
module.exports = { createRetries };
