const fs = require('node:fs'),
  path = require('node:path');
const STATE = path.resolve(
  process.env.STELLA_STATE_DIR ||
    path.join(require('node:os').homedir(), '.local', 'state', 'stella'),
);
function load(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (e) {
    if (e.code === 'ENOENT') return structuredClone(fallback);
    throw Error('Could not read ' + path.basename(file) + '. The file was left unchanged.');
  }
}
// State can contain transcripts and provider metadata. Never write through a
// pre-existing temporary file, even on a shared machine.
function writePrivate(file, contents) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = file + '.' + require('node:crypto').randomUUID() + '.tmp';
  const fd = fs.openSync(tmp, 'wx', 0o600);
  try {
    try {
      fs.writeFileSync(fd, contents);
    } finally {
      fs.closeSync(fd);
    }
    fs.renameSync(tmp, file);
  } catch (err) {
    try {
      fs.unlinkSync(tmp);
    } catch {}
    throw err;
  }
}
function write(file, data) {
  writePrivate(file, JSON.stringify(data, null, 2));
}
module.exports = { STATE, load, write, writePrivate };
