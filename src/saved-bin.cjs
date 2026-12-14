const fs = require('node:fs'),
  path = require('node:path');
const { randomInt } = require('node:crypto');
const { parseSearch } = require('./ai-controls.cjs');
const normalize = (s) =>
  s
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
function currentVideo(dump) {
  const start = dump.indexOf('package=com.amazon.firetv.youtube');
  if (start < 0) throw Error('No active YouTube video was found on this TV.');
  const block = dump.slice(start).split(/\n\s*package=/)[0];
  if (!/active=true/.test(block) || !/state=PlaybackState \{state=[23],/.test(block))
    throw Error('Play or pause a YouTube video first, then save it.');
  const match = /metadata:\s*size=\d+, description=(.+), null\s*$/m.exec(block);
  if (!match || match[1] === 'null, null')
    throw Error('YouTube did not provide a readable video title and channel.');
  return match[1].trim();
}
async function resolveVideo(description) {
  const result = await fetch(
    'https://www.youtube.com/results?search_query=' + encodeURIComponent(description),
    { headers: { 'Accept-Language': 'en-US,en;q=0.9' }, signal: AbortSignal.timeout(15000) },
  );
  if (!result.ok) throw Error('Could not look up the current YouTube video. Try saving again.');
  const candidates = parseSearch(await result.text()).filter(
    (v) => normalize(v.title + ', ' + v.channel) === normalize(description),
  );
  if (candidates.length !== 1)
    throw Error('Could not uniquely match the current video title and channel. Nothing was saved.');
  const video = candidates[0],
    url = 'https://www.youtube.com/watch?v=' + video.id;
  const response = await fetch(
    'https://www.youtube.com/oembed?format=json&url=' + encodeURIComponent(url),
    { signal: AbortSignal.timeout(7000) },
  );
  if (!response.ok) throw Error('Could not verify the video link. Nothing was saved.');
  const meta = await response.json();
  if (normalize(meta.title + ', ' + meta.author_name) !== normalize(description))
    throw Error('Video link did not match the playing title and channel. Nothing was saved.');
  return { id: video.id, title: meta.title, channel: meta.author_name, url };
}
function createSavedBin({
  run,
  tvs,
  file = path.join(require('./storage.cjs').STATE, 'saved-videos.json'),
  lookup = resolveVideo,
  pick = randomInt,
}) {
  let saving = Promise.resolve();
  function list() {
    try {
      const data = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (
        !Array.isArray(data) ||
        data.some((v) => !v || !/^[A-Za-z0-9_-]{11}$/.test(v.id) || typeof v.title !== 'string')
      )
        throw Error('invalid');
      return data;
    } catch (e) {
      if (e.code === 'ENOENT') return [];
      throw Error('The saved bin could not be read. Your saved file was left unchanged.');
    }
  }
  function update(id, changes) {
    const videos = list(),
      video = videos.find((v) => v.id === id);
    if (!video) throw Error('Saved video not found.');
    if (changes.remove === true) {
      require('./storage.cjs').write(
        file,
        videos.filter((v) => v.id !== id),
      );
      return;
    }
    if (changes.title !== undefined) {
      if (typeof changes.title !== 'string' || !changes.title.trim() || changes.title.length > 300)
        throw Error('Use a title of 1–300 characters.');
      video.title = changes.title.trim();
    }
    if (changes.favorite !== undefined) {
      if (typeof changes.favorite !== 'boolean') throw Error('Invalid favorite setting.');
      video.favorite = changes.favorite;
    }
    if (changes.category !== undefined) {
      if (typeof changes.category !== 'string' || changes.category.length > 60)
        throw Error('Use a category up to 60 characters.');
      video.category = changes.category.trim();
    }
    require('./storage.cjs').write(file, videos);
    return video;
  }
  function markPlayed(id) {
    const videos = list(),
      video = videos.find((v) => v.id === id);
    if (video) {
      video.lastPlayedAt = Date.now();
      video.playCount = (video.playCount || 0) + 1;
      require('./storage.cjs').write(file, videos);
    }
  }
  async function save(tv) {
    const perform = async () => {
      const serial = tvs[tv];
      if (!serial) throw Error('Unknown TV');
      const focus = await run(['-s', serial, 'shell', 'dumpsys', 'window']);
      if (!/mCurrentFocus[^\n]*com\.amazon\.firetv\.youtube\//.test(focus))
        throw Error('Open the video in YouTube on this TV before saving.');
      const description = currentVideo(
        await run(['-s', serial, 'shell', 'dumpsys', 'media_session']),
      );
      const video = await lookup(description);
      if (
        currentVideo(await run(['-s', serial, 'shell', 'dumpsys', 'media_session'])) !== description
      )
        throw Error('The video changed during saving. Please try again.');
      const videos = list();
      if (videos.some((v) => v.id === video.id))
        return { message: 'Already in your saved bin: ' + video.title };
      videos.push({ ...video, savedAt: new Date().toISOString(), savedFrom: tv });
      require('./storage.cjs').write(file, videos);
      return { message: `Saved “${video.title}” to your bin (${videos.length} videos).` };
    };
    const pending = saving.then(perform);
    saving = pending.catch(() => {});
    return pending;
  }
  function random(filter = '') {
    let videos = list();
    if (!videos.length)
      throw Error(
        'Your saved bin is empty. Play a video you like and say “save this video” first.',
      );
    if (filter) {
      videos =
        filter === 'favorites'
          ? videos.filter((v) => v.favorite)
          : videos.filter((v) => normalize(v.category || '') === normalize(filter));
      if (!videos.length) throw Error('No saved videos match ' + filter + '.');
    }
    // Prefer videos outside the last three plays, while always allowing a small bin.
    const recent = [...videos]
      .filter((v) => v.lastPlayedAt)
      .sort((a, b) => b.lastPlayedAt - a.lastPlayedAt)
      .slice(0, Math.min(3, videos.length - 1));
    const candidates = videos.filter((v) => !recent.some((r) => r.id === v.id));
    const video = candidates[pick(0, candidates.length)];
    return { ...video, url: 'https://www.youtube.com/watch?v=' + video.id };
  }
  return { save, random, list, update, markPlayed };
}
module.exports = { currentVideo, normalize, resolveVideo, createSavedBin };
