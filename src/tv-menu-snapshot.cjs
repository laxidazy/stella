const { randomUUID } = require('node:crypto');

// Store each UI snapshot in the shell's temporary directory only for the read.
async function readMenu(run, serial) {
  const file = '/data/local/tmp/stella-menu-' + randomUUID() + '.xml';
  const shell = (...args) => run(['-s', serial, 'shell', ...args]);
  try {
    const result = await shell('uiautomator', 'dump', file);
    if (!/dumped to:/i.test(result)) return '';
    return await shell('cat', file);
  } finally {
    await shell('rm', '-f', file).catch(() => {});
  }
}
module.exports = { readMenu };
