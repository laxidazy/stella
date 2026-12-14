const path = require('node:path'),
  net = require('node:net');
function readHostConfig({
  file = path.join(require('./storage.cjs').STATE, 'host-config.json'),
  platform = process.platform,
  env = process.env,
} = {}) {
  const saved = require('./storage.cjs').load(file, {}),
    tvs = { top: env.STELLA_TOP_TV, bottom: env.STELLA_BOTTOM_TV, ...saved.tvs };
  if (!tvs.top || !tvs.bottom)
    throw Error('Set STELLA_TOP_TV and STELLA_BOTTOM_TV to your ADB endpoints. See docs/setup.md.');
  for (const [name, value] of Object.entries(tvs)) {
    const parts = String(value).split(':');
    if (
      !['top', 'bottom'].includes(name) ||
      parts.length !== 2 ||
      net.isIP(parts[0]) !== 4 ||
      !/^\d+$/.test(parts[1]) ||
      Number(parts[1]) < 1 ||
      Number(parts[1]) > 65535
    )
      throw Error('Configure a valid IPv4:port for each TV in host-config.json.');
  }
  if (saved.alwaysOn !== undefined && typeof saved.alwaysOn !== 'boolean')
    throw Error('alwaysOn must be true or false.');
  return {
    tvs,
    alwaysOn:
      env.STELLA_ALWAYS_ON !== undefined
        ? env.STELLA_ALWAYS_ON === '1'
        : (saved.alwaysOn ?? platform !== 'win32'),
    adb: env.STELLA_ADB || saved.adb || 'adb',
  };
}
module.exports = { readHostConfig };
