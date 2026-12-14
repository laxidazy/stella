const profile = () => clean(process.env.STELLA_YOUTUBE_PROFILE);
const clean = (s) =>
  String(s || '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
function isHome(screen) {
  const labels = (screen?.lines || []).map((l) => clean(l.text));
  return (
    (labels.includes('recommended') && labels.includes('search')) ||
    (labels.includes('home') &&
      labels.includes('search') &&
      labels.some((t) => ['subscriptions', 'shorts', 'library'].includes(t)))
  );
}
function signInRequired(screen) {
  const text = (screen?.lines || []).map((l) => clean(l.text)).join(' ');
  return (
    /sign in/.test(text) &&
    /scan|qr code|use your phone|youtube\.com\/(?:activate|tv)|yt\.be\/activate|enter (?:the |this )?code|sign in to youtube/.test(
      text,
    )
  );
}
function requireSession(screen) {
  if (signInRequired(screen)) {
    const error = Error(
      'YouTube requires sign-in on this TV. Complete sign-in with the remote, then ask Stella again. Saved account data was not changed.',
    );
    error.code = 'YOUTUBE_SIGN_IN_REQUIRED';
    throw error;
  }
}
function inspectPicker(screen) {
  requireSession(screen);
  const lines = screen?.lines || [];
  if (
    !lines.some((l) =>
      /^(add account|add a kid account|watch as guest|who[’']?s watching\??)$/i.test(l.text.trim()),
    )
  )
    return null;
  const matches = lines.filter((l) => profile() && clean(l.text) === profile() && l.words?.length);
  if (matches.length !== 1)
    throw Error(
      'YouTube is asking for a profile, but the configured profile was not uniquely found. Select the configured profile with the remote, then retry.',
    );
  const words = matches[0].words;
  const x = Math.min(...words.map((w) => w.x)),
    y = Math.min(...words.map((w) => w.y));
  const right = Math.max(...words.map((w) => w.x + w.width)),
    bottom = Math.max(...words.map((w) => w.y + w.height));
  if (
    ![x, y, right, bottom].every(Number.isFinite) ||
    x < 0 ||
    y < 0 ||
    right > screen.width ||
    bottom > screen.height
  )
    throw Error('Could not verify the configured profile location.');
  return { x: Math.round((x + right) / 2), y: Math.round((y + bottom) / 2) };
}
function createProfileSelector(run, tvs, wait = (ms) => new Promise((r) => setTimeout(r, ms))) {
  async function ensure(tv, read, current) {
    const screen = current || (await read(tv)),
      point = inspectPicker(screen);
    if (!point) return false;
    const focus = await run(['-s', tvs[tv], 'shell', 'dumpsys', 'window']);
    if (!/mCurrentFocus[^\n]*com\.amazon\.firetv\.youtube/.test(focus))
      throw Error('YouTube is not active. No profile was selected.');
    if (screen.remoteNavigation) {
      if (!screen.lines.some((l) => profile() && clean(l.text) === profile() && l.profileFocused))
        throw Error(
          'The configured profile is saved but its selection focus is not verified. Select the configured profile with the remote, then retry.',
        );
      await run(['-s', tvs[tv], 'shell', 'input', 'keyevent', 'KEYCODE_DPAD_CENTER']);
    } else await run(['-s', tvs[tv], 'shell', 'input', 'tap', String(point.x), String(point.y)]);
    const deadline = Date.now() + 35000;
    for (let i = 0; i < 7 && Date.now() < deadline; i++) {
      await wait(1200);
      const after = await read(tv);
      if (inspectPicker(after)) continue;
      if (isHome(after)) return true;
    }
    throw Error(
      'The configured profile was selected, but YouTube did not finish loading Home within the startup window. Please check the TV and retry.',
    );
  }
  return { ensure };
}
module.exports = { inspectPicker, createProfileSelector, isHome, signInRequired, requireSession };
