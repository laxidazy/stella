const fs = require('node:fs');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { mediaStatus } = require('./live-status.cjs');
const CHECK_INTERVAL_MS = 2000;
function hasAdLabel(screen) {
  return screen.lines.some(
    (l) =>
      l.words?.some((w) => w.y > screen.height * 0.5) &&
      /(?:^|[\s·•])(?:sponsored\b|advertisement\b|ad(?:s)?(?:\s+\d|\s*[·•]|$))/i.test(
        l.text.trim(),
      ),
  );
}
function detectSkip(screen) {
  if (
    !screen ||
    !Array.isArray(screen.lines) ||
    !Number.isFinite(screen.width) ||
    !Number.isFinite(screen.height)
  )
    return null;
  const adLabel = hasAdLabel(screen);
  if (!adLabel) return null;
  for (const line of screen.lines) {
    // OCR can merge the adjacent icon into the label as a vertical bar or I.
    if (!/^(?:skip(?:\s+ads?)?|next(?:\s+ad)?)[\s▶►⏭>→|»›❯‣¦｜I]*$/i.test(line.text.trim()))
      continue;
    const words = line.words || [];
    if (!words.length) continue;
    const x = Math.min(...words.map((w) => w.x)),
      y = Math.min(...words.map((w) => w.y));
    const right = Math.max(...words.map((w) => w.x + w.width)),
      bottom = Math.max(...words.map((w) => w.y + w.height));
    if (
      x < screen.width * 0.65 ||
      y < screen.height * 0.65 ||
      right > screen.width ||
      bottom > screen.height ||
      right - x > screen.width * 0.3 ||
      bottom - y > screen.height * 0.1
    )
      continue;
    return { x: Math.round((x + right) / 2), y: Math.round((y + bottom) / 2) };
  }
  return null;
}
function createAdSkipper({
  adb,
  tvs,
  run,
  canCheck = () => true,
  screenReader,
  playbackReader,
  directRemote,
  queue,
  onEvent = () => {},
  now = Date.now,
  stateDir,
}) {
  const dir = stateDir || require('./storage.cjs').STATE;
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const settings = path.join(dir, 'ad-skip.json');
  let saved = { enabled: true };
  try {
    saved = JSON.parse(fs.readFileSync(settings));
  } catch {}
  const preferences = Object.fromEntries(
    Object.keys(tvs).map((tv) => [
      tv,
      {
        enabled:
          typeof saved.tvs?.[tv]?.enabled === 'boolean'
            ? saved.tvs[tv].enabled
            : saved.enabled !== false,
        pauseUntil: Number(saved.tvs?.[tv]?.pauseUntil) || 0,
      },
    ]),
  );
  let enabled = Object.values(preferences).some((p) => p.enabled);
  const inFlight = new Map(),
    screenFlight = new Map(),
    lastManual = Object.fromEntries(Object.keys(tvs).map((tv) => [tv, -Infinity]));
  const reader = screenReader ? null : require('./ad-screen-reader.cjs').createAdScreenReader();
  const pendingVerification = new Map(),
    nativeAttempts = new Map(),
    nativeWakeups = new Set(),
    timers = new Map();
  let automatic = true;
  const diagnostics =
    process.env.STELLA_AD_DIAGNOSTICS === '1' &&
    require('./ad-diagnostics.cjs').createAdDiagnostics(path.join(dir, 'ad-diagnostics'), { now });
  const states = Object.fromEntries(
    Object.keys(tvs).map((tv) => [
      tv,
      {
        message: 'Waiting for YouTube playback',
        monitoring: false,
        playback: 'unknown',
        skips: 0,
        attempts: 0,
        lastSkip: 0,
        lastCheck: 0,
        captures: 0,
        blackCaptures: 0,
        blackRetries: 0,
      },
    ]),
  );
  function status() {
    return {
      enabled,
      intervalSeconds: CHECK_INTERVAL_MS / 1000,
      tvs: Object.fromEntries(
        Object.entries(states).map(([tv, state]) => [
          tv,
          {
            ...state,
            ...preferences[tv],
            ...(directRemote ? { youtubeRemote: directRemote.status(tv) } : {}),
            monitoring: state.monitoring && allowed(tv, true),
            message: !preferences[tv].enabled
              ? 'Ad skipping is off'
              : preferences[tv].pauseUntil > now()
                ? 'Ad skipping paused until ' +
                  new Date(preferences[tv].pauseUntil).toLocaleTimeString()
                : state.message,
          },
        ]),
      ),
    };
  }
  function persist() {
    enabled = Object.values(preferences).some((p) => p.enabled);
    require('./storage.cjs').write(settings, { enabled, tvs: preferences });
    return status();
  }
  function configure(input) {
    const targets = input.tv === 'both' || input.tv === undefined ? Object.keys(tvs) : [input.tv];
    if (targets.some((tv) => !Object.hasOwn(preferences, tv)))
      throw Error('Choose top, bottom or both TVs.');
    if (input.enabled !== undefined && typeof input.enabled !== 'boolean')
      throw Error('Invalid auto-skip setting');
    if (
      input.pauseMinutes !== undefined &&
      (!Number.isInteger(input.pauseMinutes) || input.pauseMinutes < 1 || input.pauseMinutes > 1440)
    )
      throw Error('Pause ads for 1–1440 minutes.');
    if (input.enabled === undefined && input.pauseMinutes === undefined && input.resume !== true)
      throw Error('Choose enable, pause or resume.');
    for (const tv of targets) {
      pendingVerification.delete(tv);
      nativeAttempts.delete(tv);
      const p = preferences[tv];
      if (input.enabled !== undefined) {
        p.enabled = input.enabled;
        p.pauseUntil = 0;
      }
      if (input.pauseMinutes !== undefined) p.pauseUntil = now() + input.pauseMinutes * 60000;
      if (input.resume === true) {
        p.enabled = true;
        p.pauseUntil = 0;
      }
      if (!p.enabled || p.pauseUntil > now()) directRemote?.suspend?.(tv);
      onEvent({
        tv,
        action: 'adMonitor',
        source: 'command',
        outcome: 'updated',
        message: p.enabled
          ? p.pauseUntil > now()
            ? 'Ad skipping temporarily paused.'
            : 'Ad skipping enabled.'
          : 'Ad skipping disabled.',
      });
    }
    return persist();
  }
  function setEnabled(value) {
    return configure({ enabled: value });
  }
  function manual(tv) {
    for (const target of tv === undefined || tv === 'both' ? Object.keys(tvs) : [tv])
      if (Object.hasOwn(lastManual, target)) {
        lastManual[target] = now();
        pendingVerification.delete(target);
      }
  }
  function exec(file, args, options = {}) {
    return new Promise((resolve, reject) =>
      execFile(
        file,
        args,
        { windowsHide: true, timeout: 15000, maxBuffer: 12000000, ...options },
        (e, out, stderr) =>
          e
            ? reject(
                Error(
                  path.basename(file) +
                    ' ' +
                    (e.code || 'timeout') +
                    ': ' +
                    String(stderr).slice(0, 1200),
                ),
              )
            : resolve(out),
      ),
    );
  }
  async function readScreen(serial, file, state) {
    if (screenReader) return screenReader(serial);
    const started = now();
    await require('./tv-screen-capture.cjs').captureScreen(run, serial, file, {
      onEvent: (event) => {
        state.captureRecoveries = (state.captureRecoveries || 0) + 1;
        state.lastCaptureRecovery = event.errorCode;
      },
    });
    state.lastCaptureMs = now() - started;
    const ocrStarted = now(),
      screen = await reader.read(file);
    state.lastOcrMs = now() - ocrStarted;
    return screen;
  }
  function allowed(tv, native = false) {
    const remote = directRemote?.paired(tv) ? directRemote.status(tv) : null;
    return (
      automatic &&
      enabled &&
      preferences[tv].enabled &&
      preferences[tv].pauseUntil <= now() &&
      canCheck() &&
      (native ||
        (now() - lastManual[tv] >= 6000 &&
          !(remote?.connected && (remote.skipEnabled || nativeAttempts.has(tv)))))
    );
  }
  async function playing(tv, native = true) {
    const state = states[tv],
      serial = tvs[tv];
    if (!allowed(tv, native)) {
      state.monitoring = false;
      return false;
    }
    let playback;
    if (playbackReader) playback = await playbackReader(serial);
    else {
      const focus = await run(['-s', serial, 'shell', 'dumpsys', 'window']);
      if (/mCurrentFocus=[^\r\n]*com\.amazon\.firetv\.youtube\//.test(focus)) {
        const [power, media] = await Promise.all([
          run(['-s', serial, 'shell', 'dumpsys', 'power']),
          run(['-s', serial, 'shell', 'dumpsys', 'media_session']),
        ]);
        playback = {
          youtube: true,
          awake: /mWakefulness=Awake/.test(power),
          playback: mediaStatus(media, 'com.amazon.firetv.youtube').playback,
        };
      } else playback = { youtube: false };
    }
    state.lastCheck = now();
    if (!playback.youtube) {
      state.monitoring = false;
      directRemote?.suspend?.(tv);
      pendingVerification.delete(tv);
      nativeAttempts.delete(tv);
      state.playback = 'inactive';
      state.adVisible = false;
      state.skipVisible = false;
      state.message = 'Waiting: YouTube is not active';
      return false;
    }
    if (!playback.awake) {
      state.monitoring = false;
      directRemote?.suspend?.(tv);
      pendingVerification.delete(tv);
      nativeAttempts.delete(tv);
      state.playback = 'asleep';
      state.adVisible = false;
      state.skipVisible = false;
      state.message = 'Waiting: TV is asleep';
      return false;
    }
    state.playback = playback.playback;
    if (state.playback !== 'playing') {
      state.monitoring = false;
      directRemote?.suspend?.(tv);
      pendingVerification.delete(tv);
      nativeAttempts.delete(tv);
      state.adVisible = false;
      state.skipVisible = false;
      state.message =
        state.playback === 'paused'
          ? 'Waiting: YouTube is paused'
          : state.playback === 'buffering'
            ? 'Waiting: YouTube is buffering'
            : 'Waiting for confirmed YouTube playback';
      return false;
    }
    if (!allowed(tv, native)) return false;
    state.monitoring = true;
    return true;
  }
  async function readableScreen(serial, file, state, tv) {
    if (!allowed(tv)) return null;
    if (state.blackStreak > 0) state.blackRetries++;
    const screen = await readScreen(serial, file, state);
    state.captures++;
    if (screen.blank === true) {
      state.blackCaptures++;
      state.blackStreak = (state.blackStreak || 0) + 1;
    } else state.blackStreak = 0;
    return screen;
  }
  function recordScreen(tv, phase, screen, point, file) {
    const state = states[tv];
    state.visibility = screen.blank === true ? 'unavailable' : 'readable';
    if (screen.blank !== true) {
      state.lastReadableAt = now();
    }
    try {
      if (!diagnostics) return;
      diagnostics.record(
        tv,
        { phase, screen, adVisible: screen.blank !== true && hasAdLabel(screen), skipPoint: point },
        file,
      );
    } catch (e) {
      state.diagnosticRecordingError = String(e.message).slice(0, 300);
    }
  }
  function finishNative(tv) {
    const attempt = nativeAttempts.get(tv);
    if (!attempt || !attempt.accepted || !attempt.ended) return;
    nativeAttempts.delete(tv);
    if (now() - attempt.at > 10000) return;
    const state = states[tv];
    state.skips++;
    state.lastSkip = now();
    state.message = 'YouTube reports the ad ended after Skip';
    onEvent({
      tv,
      action: 'adSkip',
      source: 'youtube-remote',
      outcome: 'ad-ended',
      message: state.message,
    });
  }
  async function checkNative(tv) {
    const state = states[tv],
      native = directRemote.status(tv);
    state.source = 'youtube-remote';
    state.visibility = 'direct';
    state.directConnected = true;
    state.adVisible = ['Playing', 'Advertisement'].includes(native.adState);
    state.skipVisible = native.skipEnabled;
    if (nativeAttempts.has(tv) && now() - nativeAttempts.get(tv).at > 10000)
      nativeAttempts.delete(tv);
    if (!state.adVisible || !native.skipEnabled) {
      state.message = state.adVisible
        ? 'YouTube ad detected; waiting for Skip or Next ad'
        : 'Watching YouTube directly for Skip / Next ad';
      return;
    }
    if (
      !allowed(tv, true) ||
      (native.revision === state.lastNativeAttemptRevision &&
        now() - (state.lastAttempt ?? -Infinity) < 3000)
    )
      return;
    const attempt = {
      at: now(),
      accepted: false,
      ended: false,
      adSequence: native.adSequence || 0,
    };
    nativeAttempts.set(tv, attempt);
    const result = await directRemote.skip(tv, native.revision);
    if (!result.accepted) {
      if (nativeAttempts.get(tv) === attempt) nativeAttempts.delete(tv);
      state.message = 'YouTube Skip state changed; waiting for the next update';
      return;
    }
    attempt.accepted = true;
    state.attempts++;
    state.lastAttempt = now();
    state.lastNativeAttemptRevision = native.revision;
    state.lastDetectionToTapMs = now() - native.lastEvent;
    state.message = 'YouTube ad-skip command accepted; waiting for ad status';
    onEvent({
      tv,
      action: 'adSkip',
      source: 'youtube-remote',
      outcome: 'attempted',
      message: 'YouTube Skip command accepted after a live skippable-ad event.',
    });
    finishNative(tv);
  }
  async function check(tv) {
    const state = states[tv];
    try {
      if (!allowed(tv, true) || !(await playing(tv, true))) return;
      if (directRemote?.paired(tv)) {
        directRemote.ensure(tv).catch(() => {});
        const native = directRemote.status(tv);
        state.directConnected = native.connected;
        if (native.connected) {
          await checkNative(tv);
          if (
            native.skipEnabled ||
            nativeAttempts.has(tv) ||
            now() < (state.nextScreenProbeAt || 0)
          )
            return;
          state.nextScreenProbeAt =
            now() + (['Playing', 'Advertisement'].includes(native.adState) ? 2000 : 10000);
        }
      }
      if (screenFlight.has(tv) || !allowed(tv)) return;
      const task = Promise.resolve()
        .then(() =>
          queue
            ? queue.tryRun(tv, () => checkScreen(tv), {
                priority: 100,
                label: 'YouTube ad screen check',
              })
            : checkScreen(tv),
        )
        .catch(() => {})
        .finally(() => screenFlight.delete(tv));
      screenFlight.set(tv, task);
    } catch (e) {
      state.monitoring = false;
      state.message = 'YouTube remote unavailable; will retry';
      state.diagnostic = require('./secret-filter.cjs').diagnosticText(e.message).slice(0, 1500);
    }
  }
  async function checkScreen(tv) {
    const state = states[tv],
      serial = tvs[tv];
    let file;
    try {
      if (!allowed(tv) || !(await playing(tv, false))) return;
      state.source = 'screen';
      file = path.join(dir, `ad-check-${tv}.png`);
      const screen = await readableScreen(serial, file, state, tv);
      if (!screen) return;
      const point = detectSkip(screen);
      recordScreen(tv, 'detect', screen, point, file);
      delete state.diagnostic;
      state.lastCheck = now();
      if (screen.blank === true) {
        state.adVisible = false;
        state.skipVisible = false;
        state.nextScreenProbeAt = now() + 30000;
        state.message = directRemote?.status(tv)?.connected
          ? 'Direct ad monitor active; screen fallback is unavailable'
          : 'TV image is black; automatic ad skipping is currently unreliable';
        return;
      }
      state.adVisible = hasAdLabel(screen);
      state.skipVisible = !!point;
      // Verify a tap on the next normal check, rather than holding the TV queue
      // through an extra wait, playback probe and third screenshot.
      const previousAttempt = pendingVerification.get(tv);
      if (previousAttempt !== undefined) {
        pendingVerification.delete(tv);
        if (now() - previousAttempt <= 10000) {
          if (!state.skipVisible && !state.adVisible) {
            state.lastSkip = now();
            state.skips++;
            state.message = 'Skip control dismissed after tap';
            onEvent({
              tv,
              action: 'adSkip',
              source: 'ad-monitor',
              outcome: 'overlay-dismissed',
              message: state.message,
            });
            return;
          }
          state.message = state.skipVisible
            ? 'Skip is still visible; tap did not dismiss it'
            : 'Ad still visible; watching for the next Skip button';
          onEvent({
            tv,
            action: 'adSkip',
            source: 'ad-monitor',
            outcome: 'unverified',
            message: state.message,
          });
          if (!point) return;
        }
      }
      if (!point) {
        state.message = state.adVisible
          ? 'Ad detected; waiting for an available Skip button'
          : screen.lines.length
            ? 'Watching for a skippable ad'
            : 'No readable overlay; watching for Skip';
        return;
      }
      const detectedAt = now();
      if (!allowed(tv) || now() - (state.lastAttempt ?? -Infinity) < 3000) return;
      if (!(await playing(tv, false))) return;
      // Never tap solely from the first OCR result: the ad may already have ended.
      const confirmation = await readScreen(serial, file, state);
      state.captures++;
      if (confirmation.blank === true) state.blackCaptures++;
      const confirmedPoint = confirmation.blank === true ? null : detectSkip(confirmation);
      recordScreen(tv, 'confirm', confirmation, confirmedPoint, file);
      if (
        !confirmedPoint ||
        Math.abs(confirmedPoint.x - point.x) > screen.width * 0.03 ||
        Math.abs(confirmedPoint.y - point.y) > screen.height * 0.03
      ) {
        state.message = 'Skip changed or disappeared; tap canceled';
        return;
      }
      if (!allowed(tv)) return;
      if (!(await playing(tv, false))) return;
      if (!allowed(tv)) return;
      await run([
        '-s',
        serial,
        'shell',
        'input',
        'tap',
        String(confirmedPoint.x),
        String(confirmedPoint.y),
      ]);
      state.attempts++;
      state.lastAttempt = now();
      state.lastDetectionToTapMs = now() - detectedAt;
      pendingVerification.set(tv, now());
      state.message = 'Skip pressed; checking result';
      onEvent({
        tv,
        action: 'adSkip',
        source: 'ad-monitor',
        outcome: 'attempted',
        message: 'Skip tap sent after two matching captures.',
      });
    } catch (e) {
      state.monitoring = false;
      state.nextScreenProbeAt = now() + 5000;
      state.message =
        state.source === 'youtube-remote'
          ? 'YouTube remote unavailable; will retry'
          : 'Screen check unavailable; will retry';
      state.diagnostic = require('./secret-filter.cjs').diagnosticText(e.message).slice(0, 1500);
    } finally {
      if (file)
        try {
          fs.unlinkSync(file);
        } catch {}
    }
  }
  function runTv(tv) {
    if (inFlight.has(tv) || !allowed(tv, true)) return null;
    const started = now();
    const task = Promise.resolve()
      .then(() => check(tv))
      .finally(() => {
        states[tv].lastCycleMs = now() - started;
        inFlight.delete(tv);
        if (nativeWakeups.delete(tv))
          queueMicrotask(() => {
            Promise.resolve(runTv(tv)).catch(() => {});
          });
      });
    inFlight.set(tv, task);
    return task;
  }
  async function tick() {
    if (!enabled || !canCheck()) return;
    await Promise.all(Object.keys(tvs).map(runTv));
    await Promise.all([...screenFlight.values()]);
  }
  function schedule(tv, delay) {
    if (!automatic) return;
    const timer = setTimeout(async () => {
      const started = now();
      try {
        await runTv(tv);
      } catch {
      } finally {
        schedule(tv, Math.max(0, CHECK_INTERVAL_MS - (now() - started)));
      }
    }, delay);
    timer.unref();
    timers.set(tv, timer);
  }
  for (const tv of Object.keys(tvs)) schedule(tv, CHECK_INTERVAL_MS);
  directRemote?.onChange((tv, event) => {
    if (event.kind === 'ad') {
      const attempt = nativeAttempts.get(tv);
      if (
        attempt &&
        (['AdSkipped', 'none'].includes(event.state) ||
          (event.newAd === true && event.adSequence !== attempt.adSequence))
      ) {
        attempt.ended = true;
        finishNative(tv);
      }
    }
    if (event.kind === 'connected' || (event.kind === 'ad' && event.skipEnabled === true)) {
      if (inFlight.has(tv)) nativeWakeups.add(tv);
      else Promise.resolve(runTv(tv)).catch(() => {});
    }
  });
  return {
    status,
    setEnabled,
    configure,
    manual,
    checkNow: tick,
    close() {
      automatic = false;
      nativeWakeups.clear();
      directRemote?.onChange(() => {});
      for (const timer of timers.values()) clearTimeout(timer);
      reader?.close();
      directRemote?.close();
    },
  };
}
module.exports = { detectSkip, hasAdLabel, createAdSkipper, CHECK_INTERVAL_MS };
