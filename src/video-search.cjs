// Select relevant search videos without always replaying the first result.
const path = require('node:path'),
  { randomInt } = require('node:crypto');
const storage = require('./storage.cjs'),
  { parseSearch } = require('./ai-controls.cjs');
const normalize = (s) =>
  String(s)
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
const creatorQuery = (q) =>
  /^(?:videos? (?:from|by) |(?:from|by) )(.+?)(?: about (.+))?$/i.exec(q.trim());
const validId = (id) => /^[A-Za-z0-9_-]{11}$/.test(id || '');
function candidatesFor(videos, query) {
  const quoted = /["“]([^"”]+)["”]/.exec(query),
    clean = normalize(quoted?.[1] || query)
      .replace(/^(?:(?:a|any|some|random|another|different|youtube|videos?|from|by|about) )+/, '')
      .replace(/ (?:youtube )?(?:videos?|channel)$/, '')
      .trim();
  const words = clean.split(' ').filter(Boolean),
    ranked = videos.slice(0, 20);
  const exact = ranked.filter((v) => normalize(v.title) === clean);
  // A named title stays deterministic; broad creator/topic requests get variety.
  const by = creatorQuery(query),
    creator = ranked.filter(
      (v) => normalize(v.channel) === clean || normalize(v.channel).startsWith(clean + ' '),
    );
  if (!by && exact.length && !creator.length && (quoted || words.length >= 3))
    return { videos: exact.slice(0, 1), exact: true };
  if (by) {
    const name = normalize(by[1]);
    let matches = ranked.filter((v) => normalize(v.channel) === name);
    if (by[2]) {
      const terms = normalize(by[2]).split(' '),
        scored = matches.map((v) => ({
          v,
          score: terms.filter((w) => normalize(v.title).split(' ').includes(w)).length,
        })),
        best = Math.max(0, ...scored.map((v) => v.score));
      if (best) matches = scored.filter((v) => v.score === best).map((v) => v.v);
    }
    return { videos: matches.slice(0, 12), exact: false };
  }
  if (creator.length) return { videos: creator.slice(0, 12), exact: false };
  const significant = words.filter(
    (w) =>
      ![
        'the',
        'a',
        'an',
        'of',
        'and',
        'in',
        'on',
        'with',
        'for',
        'video',
        'videos',
        'youtube',
      ].includes(w),
  );
  if (!significant.length) return { videos: ranked.slice(0, 8), exact: false };
  const scored = ranked.map((v, index) => {
    const text = new Set(normalize(v.title + ' ' + v.channel).split(' '));
    return { v, index, score: significant.filter((w) => text.has(w)).length };
  });
  const best = Math.max(0, ...scored.map((v) => v.score));
  // Do not pull unrelated recommendation/sidebar cards into the random pool.
  return {
    videos: best
      ? scored
          .filter((v) => v.score === best)
          .slice(0, 12)
          .map((v) => v.v)
      : ranked.slice(0, 3),
    exact: false,
  };
}
function createVideoSearch({
  file = path.join(storage.STATE, 'youtube-search-history.json'),
  fetcher = fetch,
  pick = randomInt,
  now = Date.now,
} = {}) {
  let tail = Promise.resolve();
  function history() {
    const data = storage.load(file, { version: 1, recent: [] });
    if (
      data?.version !== 1 ||
      !Array.isArray(data.recent) ||
      data.recent.length > 1000 ||
      data.recent.some(
        (v) =>
          !v ||
          !validId(v.id) ||
          typeof v.query !== 'string' ||
          v.query.length > 160 ||
          !Number.isFinite(v.selectedAt),
      )
    )
      throw Error('The YouTube selection history could not be read. The file was left unchanged.');
    return data.recent.slice(-200);
  }
  async function choose(query, { signal } = {}) {
    if (typeof query !== 'string' || !query.trim() || query.length > 160)
      throw Error('Use a YouTube search of 1–160 characters.');
    signal?.throwIfAborted();
    const recent = history(),
      budget = AbortSignal.timeout(20000),
      combined = signal ? AbortSignal.any([signal, budget]) : budget;
    const timed = (ms) => AbortSignal.any([combined, AbortSignal.timeout(ms)]);
    const creatorSearch = creatorQuery(query),
      searchText = creatorSearch
        ? creatorSearch[1] + (creatorSearch[2] ? ' ' + creatorSearch[2] : '')
        : query;
    let response;
    try {
      response = await fetcher(
        'https://www.youtube.com/results?search_query=' + encodeURIComponent(searchText),
        { headers: { 'Accept-Language': 'en-US,en;q=0.9' }, signal: timed(12000) },
      );
    } catch (e) {
      signal?.throwIfAborted();
      throw Error('YouTube search could not connect. Try again shortly.');
    }
    if (!response.ok) throw Error('YouTube search could not connect.');
    const html = await response.text();
    combined.throwIfAborted();
    if (html.length > 8000000) throw Error('YouTube search returned too much data.');
    let videos = parseSearch(html);
    if (/\bufc\b/i.test(query)) {
      const official = videos.filter((v) => /^ufc(?:\s|$)/i.test(v.channel));
      if (official.length) videos = official;
    }
    const selection = candidatesFor(videos, query),
      remaining = [...selection.videos];
    for (let tries = 0; remaining.length && tries < 5; tries++) {
      signal?.throwIfAborted();
      if (budget.aborted) break;
      const unseen = remaining.filter((v) => !recent.some((h) => h.id === v.id));
      const pool = unseen.length
        ? unseen
        : [
            remaining.reduce((oldest, v) =>
              recent.findIndex((h) => h.id === v.id) < recent.findIndex((h) => h.id === oldest.id)
                ? v
                : oldest,
            ),
          ];
      const video = pool[pick(0, pool.length)];
      remaining.splice(
        remaining.findIndex((v) => v.id === video.id),
        1,
      );
      const url = 'https://www.youtube.com/watch?v=' + video.id;
      try {
        const meta = await fetcher(
          'https://www.youtube.com/oembed?format=json&url=' + encodeURIComponent(url),
          { signal: timed(4000) },
        );
        if (!meta.ok) continue;
      } catch (e) {
        signal?.throwIfAborted();
        continue;
      }
      combined.throwIfAborted();
      storage.write(file, {
        version: 1,
        recent: [
          ...recent.filter((h) => h.id !== video.id),
          { id: video.id, query: query.trim(), selectedAt: now() },
        ].slice(-200),
      });
      return { ...video, url };
    }
    throw Error(
      'No available YouTube video found for “' +
        query +
        '”. Try another topic or paste a video link.',
    );
  }
  function find(query, options = {}) {
    const task = tail.then(() => choose(query, options));
    tail = task.catch(() => {});
    return task;
  }
  return { find };
}
module.exports = { createVideoSearch, candidatesFor, normalize };
