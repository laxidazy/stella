const fs = require('node:fs'),
  path = require('node:path'),
  { createHash } = require('node:crypto');
// A small local record preserves evidence that previously disappeared at the
// end of each check. Black frames do not overwrite the last readable images.
function createAdDiagnostics(dir, { now = Date.now, historyLimit = 80, imageLimit = 8 } = {}) {
  const histories = new Map(),
    slots = new Map();
  function record(tv, { phase, screen, adVisible, skipPoint }, file) {
    if (!/^[a-z0-9_-]+$/i.test(tv)) throw Error('Invalid diagnostic TV name.');
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const entry = {
      time: now(),
      phase,
      blank: screen.blank === true,
      width: screen.width,
      height: screen.height,
      adVisible: !!adVisible,
      skipPoint: skipPoint || null,
      lines: (screen.lines || []).slice(0, 24).map((line) => ({
        text: String(line.text || '').slice(0, 180),
        words: (line.words || []).slice(0, 32).map((w) => ({
          text: String(w.text || '').slice(0, 80),
          x: w.x,
          y: w.y,
          width: w.width,
          height: w.height,
        })),
      })),
    };
    if (file && fs.existsSync(file)) {
      if (entry.blank) {
        const name = `${tv}-black.png`;
        if (!fs.existsSync(path.join(dir, name)))
          require('./storage.cjs').writePrivate(path.join(dir, name), fs.readFileSync(file));
        entry.image = name;
      } else {
        const slot = slots.get(tv) || 0,
          name = `${tv}-readable-${slot}.png`;
        require('./storage.cjs').writePrivate(path.join(dir, name), fs.readFileSync(file));
        slots.set(tv, (slot + 1) % imageLimit);
        entry.image = name;
      }
    }
    if (entry.image)
      entry.imageSha256 = createHash('sha256')
        .update(fs.readFileSync(path.join(dir, entry.image)))
        .digest('hex');
    const history = histories.get(tv) || [];
    history.push(entry);
    if (history.length > historyLimit) history.splice(0, history.length - historyLimit);
    histories.set(tv, history);
    require('./storage.cjs').write(path.join(dir, tv + '.json'), {
      tv,
      updatedAt: entry.time,
      imageLimit,
      history,
    });
    return entry;
  }
  return { record };
}
module.exports = { createAdDiagnostics };
