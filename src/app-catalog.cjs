const path = require('node:path');
const { STATE, load, write } = require('./storage.cjs');
const { aliases, normalize, choosePackage, appAmbiguity } = require('./apps.cjs');
const names = {
  netflix: 'Netflix',
  hulu: 'Hulu',
  disneyplus: 'Disney Plus',
  primevideo: 'Prime Video',
  max: 'Max',
  peacock: 'Peacock',
  tubi: 'Tubi',
  plutotv: 'Pluto TV',
  spotify: 'Spotify',
  youtube: 'YouTube',
  youtubetv: 'YouTube TV',
  paramountplus: 'Paramount Plus',
  appletv: 'Apple TV',
  espn: 'ESPN',
  plex: 'Plex',
  sling: 'Sling',
  silk: 'Silk Browser',
  kodi: 'Kodi',
};
function createAppCatalog({
  run,
  tvs,
  file = path.join(STATE, 'app-catalog.json'),
  now = Date.now,
}) {
  const data = load(file, {});
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw Error('Invalid app catalog.');
  function validTv(tv) {
    if (!Object.hasOwn(tvs, tv)) throw Error('Choose top or bottom TV.');
  }
  function knownName(pkg) {
    const key = Object.keys(names).find((k) => aliases[k]?.includes(pkg));
    return key ? names[key] : pkg;
  }
  function entry(tv, pkg) {
    return data[tv]?.apps?.find((a) => a.package === pkg);
  }
  async function scan(tv) {
    validTv(tv);
    const serial = tvs[tv],
      installed = (await run(['-s', serial, 'shell', 'pm', 'list', 'packages']))
        .split(/\r?\n/)
        .map((s) => /^package:([A-Za-z0-9_.]+)$/.exec(s.trim())?.[1])
        .filter(Boolean);
    const launcher = new Set();
    let supported = false;
    for (const category of [
      'android.intent.category.LEANBACK_LAUNCHER',
      'android.intent.category.LAUNCHER',
    ]) {
      try {
        const out = await run([
          '-s',
          serial,
          'shell',
          'cmd',
          'package',
          'query-activities',
          '--brief',
          '--components',
          '-a',
          'android.intent.action.MAIN',
          '-c',
          category,
        ]);
        if (!/Unknown command|Error:|Exception/.test(out)) {
          supported = true;
          for (const line of out.split(/\r?\n/)) {
            const match = /^([A-Za-z0-9_.]+)\/[A-Za-z0-9_.$]+$/.exec(line.trim());
            if (match) launcher.add(match[1]);
          }
        }
      } catch {}
    }
    const apps = installed
      .filter((pkg) => launcher.has(pkg) || Object.values(aliases).some((a) => a.includes(pkg)))
      .map((pkg) => ({
        package: pkg,
        name: entry(tv, pkg)?.name || knownName(pkg),
        aliases: entry(tv, pkg)?.aliases || [],
        favorite:
          entry(tv, pkg)?.favorite ??
          [
            'com.amazon.firetv.youtube',
            'com.peacock.peacockfiretv',
            'com.peacocktv.peacockandroid',
          ].includes(pkg),
        launchable: launcher.has(pkg),
      }));
    // Retain custom labels for installed packages even if launcher enumeration is unavailable.
    for (const old of data[tv]?.apps || [])
      if (installed.includes(old.package) && !apps.some((a) => a.package === old.package))
        apps.push(old);
    data[tv] = {
      scannedAt: now(),
      enumerationAvailable: supported,
      apps: apps.sort((a, b) => a.name.localeCompare(b.name)),
    };
    write(file, data);
    return data[tv];
  }
  function update(tv, pkg, name, customAliases, favorite) {
    validTv(tv);
    const item = entry(tv, pkg);
    if (!item) throw Error('Refresh this TV’s app catalog before editing that app.');
    if (
      typeof name !== 'string' ||
      !name.trim() ||
      name.length > 120 ||
      !Array.isArray(customAliases) ||
      customAliases.length > 15 ||
      customAliases.some((a) => typeof a !== 'string' || !a.trim() || a.length > 120)
    )
      throw Error('Use an app name and up to 15 short aliases.');
    if (favorite !== undefined && typeof favorite !== 'boolean')
      throw Error('Invalid favorite setting.');
    item.name = name.trim();
    item.aliases = [...new Set(customAliases.map((a) => a.trim()))];
    if (favorite !== undefined) item.favorite = favorite;
    write(file, data);
    return item;
  }
  function resolve(tv, packages, name) {
    validTv(tv);
    if (typeof name !== 'string' || !name.trim() || name.length > 120)
      throw Error('Name the installed TV app to open.');
    if (packages.includes(name.trim())) return name.trim();
    const key = normalize(name);
    const custom = (data[tv]?.apps || []).filter(
      (a) =>
        packages.includes(a.package) && [a.name, ...a.aliases].some((n) => normalize(n) === key),
    );
    if (custom.length > 1)
      throw appAmbiguity(
        custom.map((a) => a.package),
        name,
      );
    return custom[0]?.package || choosePackage(packages, name);
  }
  return {
    scan,
    update,
    resolve,
    list: (tv) => {
      validTv(tv);
      const result = data[tv] || { apps: [], scannedAt: null };
      return {
        ...result,
        apps: result.apps.map((a) => ({
          ...a,
          favorite:
            a.favorite ??
            [
              'com.amazon.firetv.youtube',
              'com.peacock.peacockfiretv',
              'com.peacocktv.peacockandroid',
            ].includes(a.package),
        })),
      };
    },
    label: (tv, pkg) => (pkg ? entry(tv, pkg)?.name || knownName(pkg) : null),
  };
}
module.exports = { createAppCatalog };
