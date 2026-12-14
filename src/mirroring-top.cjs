const delay = (ms) => new Promise((r) => setTimeout(r, ms));
const { menuNodes, navigationStep, seekDownStep } = require('./mirroring-menu.cjs');
function focusedText(xml) {
  const stack = [],
    values = [];
  const decode = (s) =>
    s
      .replace(/&amp;/g, '&')
      .replace(/&quot;/g, '"')
      .replace(/&apos;/g, "'")
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>');
  for (const match of xml.matchAll(/<\/?node\b[^>]*>/g)) {
    const tag = match[0];
    if (tag.startsWith('</')) {
      stack.pop();
      continue;
    }
    const active = stack.at(-1) || /\b(?:selected|focused)="true"/.test(tag);
    if (active)
      for (const attr of tag.matchAll(/\b(?:text|content-desc)="([^"]*)"/g))
        if (attr[1]) values.push(decode(attr[1]));
    if (!tag.endsWith('/>')) stack.push(active);
  }
  return [...new Set(values)];
}
function createTopMirroring(run, serial, { wait = delay, cast } = {}) {
  let busy = false;
  const openCast = cast || require('./cast-selector.cjs').createCastSelector().open;
  async function snapshot() {
    for (let attempt = 0; attempt < 3; attempt++) {
      await wait(attempt ? 700 : 400);
      const xml = await require('./tv-menu-snapshot.cjs').readMenu(run, serial);
      if (/<hierarchy\b|<node\b/.test(xml)) return xml;
    }
    throw Error(
      'The top TV did not provide a fresh menu. Make sure it is awake, then retry mirroring.',
    );
  }
  async function focus(label, { seekDown = false } = {}) {
    let previous = '',
      unchanged = 0;
    for (let attempt = 0; attempt < 12; attempt++) {
      const xml = await snapshot(),
        nodes = menuNodes(xml),
        focused = nodes.filter((n) => n.focused === 'true');
      if (focused.some((n) => n.labels.includes(label))) return;
      const signature = JSON.stringify(focused.map((n) => [n.labels, n.bounds]));
      unchanged = signature === previous ? unchanged + 1 : 0;
      previous = signature;
      if (unchanged >= 2) break;
      const step = navigationStep(xml, label) || (seekDown ? seekDownStep(xml) : null);
      if (!step) break;
      if (step.focused) return;
      await key(step.key, step.count);
    }
    throw Error(
      'Could not verify ' + label + ' on the top TV. No unverified menu option was activated.',
    );
  }
  async function key(name, count = 1) {
    for (let i = 0; i < count; i++) {
      await run(['-s', serial, 'shell', 'input', 'keyevent', name]);
      await wait(250);
    }
  }
  async function start() {
    if (busy) throw Error('A top-TV mirroring request is already running.');
    busy = true;
    try {
      await require('./power.cjs').createPowerControl(run, { top: serial }).wake('top');
      for (let attempt = 0; attempt < 5; attempt++) {
        if (/mWakefulness=Awake/.test(await run(['-s', serial, 'shell', 'dumpsys', 'power'])))
          break;
        if (attempt === 4)
          throw Error('The top TV did not wake. Turn it on, then retry mirroring.');
        await wait(700);
      }
      // Older launchers restore Home for the Settings intent; the updated
      // launcher opens a separate Settings grid and has no Home Settings gear.
      await key('KEYCODE_HOME');
      await wait(1200);
      const home = await snapshot();
      if (menuNodes(home).some((n) => n['resource-id'] === 'nav-tab-menu-tab')) {
        const result = await run([
          '-s',
          serial,
          'shell',
          'am',
          'start',
          '-a',
          'android.settings.SETTINGS',
        ]);
        if (/Error:|Exception/i.test(result)) throw Error('The top TV could not open Settings.');
        await wait(800);
        const settings = await snapshot();
        if (
          !menuNodes(settings).some(
            (n) => n.focusable === 'true' && n.labels.includes('Display & Sounds'),
          )
        )
          throw Error(
            'Could not verify the updated top TV Settings grid. No unverified menu option was activated.',
          );
      } else {
        await focus('Settings');
        await key('KEYCODE_DPAD_DOWN');
      }
      await focus('Display & Sounds', { seekDown: true });
      await key('KEYCODE_DPAD_CENTER');
      const displayMenu = await snapshot();
      if (!menuNodes(displayMenu).some((n) => n.labels.includes('Picture Settings')))
        throw Error('Top TV Display & Sounds did not open as expected.');
      await focus('Enable Display Mirroring', { seekDown: true });
      // Miracast may drop the network control connection as the receiver starts.
      try {
        await key('KEYCODE_DPAD_CENTER');
      } catch (e) {
        if (!/offline|closed|disconnect|device|timeout|not found|killed/i.test(e.message)) throw e;
      }
      return require('./cast-selector.cjs').castResult('top', await openCast());
    } finally {
      busy = false;
    }
  }
  async function stop() {
    return require('./cast-selector.cjs').castResult('top', await openCast(), { stop: true });
  }
  return { start, stop };
}
module.exports = { focusedText, createTopMirroring };
