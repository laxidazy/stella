const normalize = (s) =>
  String(s)
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');
const aliases = {
  netflix: ['com.netflix.ninja'],
  hulu: ['com.hulu.plus'],
  disneyplus: ['com.disney.disneyplus'],
  disney: ['com.disney.disneyplus'],
  primevideo: ['com.amazon.avod', 'com.amazon.firebat'],
  amazonprime: ['com.amazon.avod', 'com.amazon.firebat'],
  max: ['com.wbd.stream', 'com.hbo.hbonow'],
  hbomax: ['com.wbd.stream', 'com.hbo.hbonow'],
  peacock: ['com.peacock.peacockfiretv', 'com.peacocktv.peacockandroid'],
  peacocktv: ['com.peacock.peacockfiretv', 'com.peacocktv.peacockandroid'],
  tubi: ['com.tubitv'],
  plutotv: ['tv.pluto.android'],
  pluto: ['tv.pluto.android'],
  spotify: ['com.spotify.tv.android'],
  youtube: ['com.amazon.firetv.youtube'],
  youtubetv: ['com.amazon.firetv.youtube.tv'],
  paramountplus: ['com.cbs.ott'],
  paramount: ['com.cbs.ott'],
  appletv: ['com.apple.atve.amazon.appletv'],
  espn: ['com.espn.score_center'],
  plex: ['com.plexapp.android'],
  sling: ['com.sling'],
  silk: ['com.amazon.cloud9'],
  browser: ['com.amazon.cloud9'],
  kodi: ['org.xbmc.kodi'],
};
aliases.amazonprimevideo = aliases.primevideo;
aliases.prime = aliases.primevideo;
aliases.amazonvideo = aliases.primevideo;
function appAmbiguity(packages, name) {
  const error = Error(
    'More than one installed app matches “' +
      name +
      '”: ' +
      packages.join(', ') +
      '. Choose the app or its package name.',
  );
  error.code = 'APP_AMBIGUOUS';
  error.candidates = [...new Set(packages)];
  const key = normalize(name),
    family = Object.hasOwn(aliases, key) ? aliases[key] : null;
  error.sameFamily = !!family && packages.every((p) => family.includes(p));
  return error;
}
function choosePackage(packages, name) {
  if (typeof name !== 'string' || !name.trim() || name.length > 120 || /[\r\n]/.test(name))
    throw Error('Name the installed TV app to open.');
  const key = normalize(name),
    known = Object.hasOwn(aliases, key) ? aliases[key] : null;
  let matches = known
    ? packages.filter((p) => known.includes(p))
    : packages.filter(
        (p) =>
          p === name ||
          normalize(p) === key ||
          p.split('.').some((part) => normalize(part) === key),
      );
  matches = [...new Set(matches)];
  if (!matches.length)
    throw Error(
      'Could not find an installed app matching “' + name + '”. Try its full app/package name.',
    );
  if (matches.length !== 1) throw appAmbiguity(matches, name);
  return matches[0];
}
function createAppControl(
  run,
  tvs,
  { wait = (ms) => new Promise((r) => setTimeout(r, ms)), catalog } = {},
) {
  async function open(tv, name) {
    const serial = tvs[tv];
    if (!serial) throw Error('Unknown TV');
    await require('./power.cjs').createPowerControl(run, tvs).wake(tv);
    const output = await run(['-s', serial, 'shell', 'pm', 'list', 'packages']);
    const packages = output
      .split(/\r?\n/)
      .map((s) => /^package:([A-Za-z0-9_]+(?:\.[A-Za-z0-9_]+)+)$/.exec(s.trim())?.[1])
      .filter(Boolean);
    let pkg,
      component = '';
    async function launchComponent(candidate) {
      for (const category of [
        'android.intent.category.LEANBACK_LAUNCHER',
        'android.intent.category.LAUNCHER',
      ]) {
        const resolved = await run([
          '-s',
          serial,
          'shell',
          'cmd',
          'package',
          'resolve-activity',
          '--brief',
          '-a',
          'android.intent.action.MAIN',
          '-c',
          category,
          '-p',
          candidate,
        ]);
        const component = resolved
          .split(/\r?\n/)
          .map((s) => s.trim())
          .find(
            (s) => /^[A-Za-z0-9_.]+\/[A-Za-z0-9_.$]+$/.test(s) && s.split('/')[0] === candidate,
          );
        if (component)
          return {
            package: candidate,
            component,
            tvLauncher: category === 'android.intent.category.LEANBACK_LAUNCHER',
          };
      }
      return null;
    }
    try {
      pkg = catalog ? catalog.resolve(tv, packages, name) : choosePackage(packages, name);
    } catch (e) {
      if (
        e.code !== 'APP_AMBIGUOUS' ||
        !Array.isArray(e.candidates) ||
        e.candidates.length > 20 ||
        e.candidates.some((p) => !packages.includes(p))
      )
        throw e;
      const available = [];
      for (const candidate of e.candidates) {
        const found = await launchComponent(candidate);
        if (found) available.push(found);
      }
      const tvApps = available.filter((a) => a.tvLauncher),
        matches = e.sameFamily && tvApps.length ? tvApps : available;
      if (matches.length !== 1) {
        if (!matches.length)
          throw Error(
            'None of the matching installed packages has a launchable TV app screen. Refresh the app catalog.',
          );
        throw appAmbiguity(
          matches.map((a) => a.package),
          name,
        );
      }
      pkg = matches[0].package;
      component = matches[0].component;
    }
    // Package must come from this TV's inventory, never from model-generated shell text.
    if (!component) component = (await launchComponent(pkg))?.component || '';
    if (!component) throw Error('This installed package has no launchable app screen: ' + pkg);
    const launched = await run([
      '-s',
      serial,
      'shell',
      'am',
      'start',
      '-W',
      '-a',
      'android.intent.action.MAIN',
      '-n',
      component,
    ]);
    if (/Error:|Exception|Status:\s*(?!ok)\w+/i.test(launched))
      throw Error('The TV could not launch ' + name + '.');
    await wait(1200);
    for (let attempt = 0; attempt < 5; attempt++) {
      if (attempt) await wait(400);
      const focus = await run(['-s', serial, 'shell', 'dumpsys', 'window']);
      const active = focus.split(/\r?\n/).filter((s) => /mCurrentFocus|mFocusedApp/.test(s));
      if (active.some((s) => s.includes(pkg + '/')))
        return { message: 'Opened ' + name + ' (' + pkg + ').', package: pkg };
    }
    throw Error(
      'Launch requested for ' + name + ', but the TV did not confirm it in the foreground.',
    );
  }
  return { open };
}
module.exports = { createAppControl, choosePackage, aliases, normalize, appAmbiguity };
