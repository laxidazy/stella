const fs = require('node:fs'),
  path = require('node:path');
const { protect } = require('./host-secrets.cjs');
function createMusicCredentials({ stateDir, protection = protect } = {}) {
  const file = path.join(stateDir, 'music-vault.json');
  return {
    async load(url) {
      let encoded;
      try {
        encoded = fs.readFileSync(file, 'utf8');
      } catch (e) {
        if (e.code === 'ENOENT') return '';
        throw e;
      }
      const saved = JSON.parse(await protection(encoded, true));
      return saved.url === url && typeof saved.token === 'string' ? saved.token : '';
    },
    async save(url, token) {
      const encoded = await protection(JSON.stringify({ url, token }));
      require('./storage.cjs').writePrivate(file, encoded);
    },
  };
}
module.exports = { createMusicCredentials };
