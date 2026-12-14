// Installed-library matching only. No online guessing or game installation.
const { launchReference } = require('./voice.js');
const normalize = (s) =>
  String(s || '')
    .replace(/[®™]/g, '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[’']/g, '')
    .replace(/([a-z])([0-9])/g, '$1 $2')
    .replace(/([0-9])([a-z])/g, '$1 $2')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .replace(/\s+/g, ' ')
    .replace(
      /\b(ii|iii|iv|v|vi|vii|viii|ix)\b/g,
      (n) => ({ ii: '2', iii: '3', iv: '4', v: '5', vi: '6', vii: '7', viii: '8', ix: '9' })[n],
    );
const STOP = new Set(['a', 'an', 'the', 'of', 'and', 'for', 'on', 'game', 'games']);
const addon = (a) =>
  a.isGame !== true &&
  !a.aumid &&
  /\b(content pack|add[ -]?on|dlc|season pass|currency pack)\b/i.test(a.name);
const stripPlatform = (s) =>
  String(s)
    .replace(/[®™]/g, '')
    .replace(/\s*(?:[-–]\s*)?\bXbox(?:\s+(?:Series\s+X\s*\|\s*S|One))?\s*$/i, '')
    .trim();
function forms(name) {
  const base = stripPlatform(name),
    plain = base
      .replace(
        /(?:\s*[-:–]\s*|\s+)(?:(?:19|20)\d\d\s+)?(?:standard|digital deluxe|deluxe|ultimate|premium|definitive|anniversary|complete|game of the year|gold|\d{4})?\s*edition$/i,
        '',
      )
      .trim();
  return [
    ...new Set(
      [normalize(base), normalize(plain), ...plain.split(':').slice(1).map(normalize)].filter(
        Boolean,
      ),
    ),
  ];
}
const terms = (s) =>
  normalize(s)
    .split(' ')
    .filter((w) => w && !STOP.has(w));
function score(query, variants) {
  const q = normalize(query).replace(/\b(?:[a-z] ){1,}[a-z]\b/g, (t) => t.replace(/ /g, '')),
    qt = terms(q),
    compact = q.replace(/ /g, '');
  if (!qt.length) return 0;
  let best = 0;
  for (const title of variants) {
    if (title === q || title.replace(/ /g, '') === compact) best = Math.max(best, 5);
    const words = title.split(' '),
      significant = words.filter((w) => !STOP.has(w));
    if (qt.every((w) => significant.includes(w))) best = Math.max(best, 2);
    for (const list of [words, significant]) {
      const acronym = list.map((w) => (/^\d+$/.test(w) ? w : w[0])).join('');
      if (acronym.length >= 2 && acronym === compact) best = Math.max(best, 3);
      const franchise = acronym.replace(/\d+$/, '');
      if (franchise.length >= 2 && franchise === compact) best = Math.max(best, 2);
      if (list.length > 2) {
        const prefix = list
          .slice(0, 2)
          .map((w) => w[0])
          .join('');
        if (prefix.length >= 2 && prefix === compact) best = Math.max(best, 1);
      }
    }
  }
  return best;
}
function choices(found, query) {
  const names = found.map((a) => a.name);
  const e = Error(
    'Which Xbox title did you mean by “' + query + '”: ' + names.slice(0, 5).join('; ') + '?',
  );
  e.code = 'XBOX_TITLE_AMBIGUOUS';
  e.clarification = true;
  e.candidates = names;
  throw e;
}
function choose(found, query, { explicit = false } = {}) {
  if (found.length !== 1) choices(found, query);
  const app = found[0];
  if (
    !explicit &&
    /\b(beta|demo|trial)\b/i.test(app.name) &&
    !new RegExp('\\b' + /\b(beta|demo|trial)\b/i.exec(app.name)[1] + '\\b', 'i').test(query)
  )
    choices(found, query);
  return app;
}
function contentReferences(all) {
  const base = all.filter((a) => !addon(a));
  return all.filter(addon).flatMap((pack) => {
    const stem = String(pack.name)
        .replace(/\s*[-–:]?\s*(?:content pack|add[ -]?on|dlc|season pass|currency pack)\b.*$/i, '')
        .trim(),
      key = normalize(stem);
    const parents = base
      .filter((a) => key.startsWith(normalize(stripPlatform(a.name)) + ' '))
      .sort((a, b) => normalize(b.name).length - normalize(a.name).length);
    if (!parents.length) return [];
    const longest = normalize(parents[0].name).length,
      matching = parents.filter((a) => normalize(a.name).length === longest);
    return matching.map((app) => ({ app, pack, variants: forms(stem) }));
  });
}
function resolveTitle(all, query, { gamesOnly = false } = {}) {
  const q = normalize(query);
  if (!q) throw Error('Name an installed Xbox title.');
  const launchable = all.filter((a) => !addon(a) && (!gamesOnly || a.isGame === true));
  const id = launchable.filter((a) => a.id === query);
  if (id.length) return choose(id, query, { explicit: true });
  const exact = launchable.filter((a) => normalize(a.name) === q);
  if (exact.length) return choose(exact, query, { explicit: true });
  const aliases = launchable.filter((a) => (a.aliases || []).some((v) => normalize(v) === q));
  if (aliases.length) return choose(aliases, query, { explicit: true });
  const ranked = launchable
      .map((a) => ({ a, n: score(query, forms(a.name)) }))
      .filter((a) => a.n > 0),
    best = Math.max(0, ...ranked.map((a) => a.n));
  if (best)
    return choose(
      ranked.filter((a) => a.n === best).map((v) => v.a),
      query,
    );
  const references = contentReferences(all).filter(
      (r) => (!gamesOnly || r.app.isGame === true) && score(query, r.variants) > 0,
    ),
    unique = [...new Map(references.map((r) => [r.app.id, r.app])).values()];
  if (unique.length) {
    const app = choose(unique, query);
    return {
      ...app,
      launchNotice:
        'This opens the ' +
        stripPlatform(app.name) +
        ' hub. Select ' +
        String(query).trim() +
        ' inside its menu.',
      requestedTitle: String(query).trim(),
      launchTarget: 'hub',
    };
  }
  const content = all.find((a) => addon(a) && (a.id === query || normalize(a.name) === q));
  if (content)
    throw Error(
      '“' +
        content.name +
        '” is installed content, not a separate launchable game. Open its main game hub instead.',
    );
  const e = Error(
    'Installed Xbox title not found for “' +
      String(query).slice(0, 160) +
      '”. Try a title word or refresh the Xbox library.',
  );
  e.code = 'XBOX_TITLE_NOT_FOUND';
  throw e;
}
function catalog(all) {
  return all
    .filter((a) => a.isGame === true && !addon(a))
    .slice(0, 100)
    .map((a) => {
      const f = forms(a.name),
        aliases = new Set([...(a.aliases || []), ...f]);
      for (const title of f) {
        const words = title.split(' ');
        if (words[0]?.length >= 3) aliases.add(words[0]);
        if (words.length > 1 && !title.includes('edition')) {
          const acronym = words.map((w) => (/^\d+$/.test(w) ? w : w[0])).join('');
          if (!/^.[0-9]+$/.test(acronym)) aliases.add(acronym);
          const franchise = acronym.replace(/\d+$/, '');
          if (franchise.length >= 2) aliases.add(franchise);
        }
      }
      const refs = contentReferences(all).filter((r) => r.app.id === a.id);
      return {
        name: a.name,
        aliases: [...aliases].filter((v) => normalize(v) !== normalize(a.name)).slice(0, 16),
        ...(refs.length
          ? {
              includedContent: refs.map((r) => r.variants[0]).slice(0, 12),
              note: 'Included titles open this shared hub; their in-game menu selection is separate.',
            }
          : {}),
      };
    });
}
function gameRequest(all, text) {
  if (typeof text !== 'string' || text.length > 1500) return null;
  let s = text
    .trim()
    .replace(/^(?:hey\s+)?stella\b[,!:.?\s]*/i, '')
    .replace(/^(?:can|could|would) you(?: please)?\s+/i, '')
    .replace(/^please\s+/i, '');
  if (/\b(top|upper|bottom|lower|tvs?|televisions?|screens?|don.?t|do not|never|except)\b/i.test(s))
    return null;
  const reference = launchReference(s);
  if (!reference) return null;
  const query = reference
    .replace(/\s+(?:on\s+)?(?:the\s+)?(?:xbox(?: series x)?|console)\s*$/i, '')
    .trim();
  if (!query || /["“”]/.test(query)) return null;
  try {
    const app = resolveTitle(all, query, { gamesOnly: true });
    if (
      /\b(and|then|also|but)\b/i.test(query) &&
      ![app.name, ...(app.aliases || [])].some((n) => normalize(n) === normalize(query))
    )
      return null;
    return { tv: 'bottom', action: 'xboxLaunch', url: query, resolvedTitle: app.name };
  } catch (e) {
    if (e.clarification) throw e;
    if (e.code === 'XBOX_TITLE_NOT_FOUND') return null;
    throw e;
  }
}
function createGameResolver(getApps, { now = Date.now, ttl = 120000 } = {}) {
  let pending = null;
  function resolve(text) {
    const current = getApps();
    if (pending && now() - pending.at > ttl) pending = null;
    try {
      const direct = gameRequest(current, text);
      if (direct) {
        pending = null;
        return direct;
      }
    } catch (e) {
      if (e.clarification) {
        pending = { names: e.candidates || [], at: now() };
      }
      throw e;
    }
    if (pending && typeof text === 'string') {
      const choice = text
        .trim()
        .replace(/^(?:(?:i meant|i mean|go with|choose|the|please)\s+)+/i, '')
        .replace(/\s+(?:one|please)[.!?]*$/i, '')
        .replace(/[.!?]+$/, '');
      const pool = current.filter((a) => pending.names.includes(a.name));
      if (
        choice &&
        !/\b(stop|cancel|never|don.?t|do not|open|launch|play|turn|and|then|what|weather)\b/i.test(
          choice,
        )
      ) {
        try {
          const selected = resolveTitle(pool, choice, { gamesOnly: true });
          pending = null;
          return {
            tv: 'bottom',
            action: 'xboxLaunch',
            url: selected.name,
            resolvedTitle: selected.name,
          };
        } catch (e) {
          if (e.clarification) throw e;
        }
      }
      pending = null;
    }
    return null;
  }
  resolve.clear = () => {
    pending = null;
  };
  return resolve;
}
module.exports = {
  createGameResolver,
  resolveTitle,
  catalog,
  gameRequest,
  normalize,
  addon,
  forms,
};
