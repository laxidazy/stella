// A track-bound request backed by Music Assistant's own player sleep timer.
// Persist only the timer we own; never stop a replacement track or clear another timer.
function createTrackStop({
  file,
  load,
  write,
  now = Date.now,
  adapter,
  snapshot,
  playerId,
  onEvent = () => {},
}) {
  let plan = load(file, null);
  if (
    plan &&
    (!Number.isFinite(plan.armedAt) ||
      typeof plan.itemId !== 'string' ||
      !plan.itemId ||
      (!Number.isFinite(plan.expiresAt) && plan.expiresAt !== null))
  )
    plan = null;
  const save = (value) => {
    write(file, value);
    plan = value;
  };
  const owns = (expiry, p = plan) =>
    !!p && p.expiresAt !== null && Number.isFinite(expiry) && Math.abs(expiry - p.expiresAt) < 0.05;
  const same = (s) =>
    s.player.id === plan.playerId &&
    s.queueId === plan.queueId &&
    s.current.queueItemId === plan.itemId &&
    s.current.uri === plan.uri;
  function status() {
    return plan
      ? {
          active: true,
          track: plan.name,
          paused: plan.expiresAt === null,
          expiresAt: plan.expiresAt === null ? null : plan.expiresAt * 1000,
          error: plan.error || null,
        }
      : null;
  }
  async function cancel(signal) {
    if (!plan) return false;
    const expiry = await adapter().getStopTimer(signal);
    if (owns(expiry)) await adapter().clearStopTimer(signal);
    save(null);
    onEvent({
      action: 'music:cancelStopAfterCurrent',
      outcome: 'confirmed',
      message: 'Stop after this song canceled.',
    });
    return true;
  }
  async function suspend(signal) {
    if (!plan) return;
    const expiry = await adapter().getStopTimer(signal);
    if (expiry != null && !owns(expiry)) {
      save(null);
      return;
    }
    if (owns(expiry)) await adapter().clearStopTimer(signal);
    save({ ...plan, expiresAt: null, error: null });
  }
  async function schedule(s, signal) {
    const remaining = s.current.duration - s.elapsed;
    if (!Number.isFinite(remaining) || remaining <= 0)
      throw Error(
        'The current song has no reliable remaining playback time. Try again once its timing updates.',
      );
    const expiry = await adapter().setStopTimer(Math.max(1, Math.ceil(remaining)), signal);
    if (!Number.isFinite(expiry)) throw Error('The music player did not confirm the stop timer.');
    const observed = await adapter().getStopTimer(signal);
    if (!Number.isFinite(observed) || Math.abs(observed - expiry) >= 0.05)
      throw Error('The music player did not confirm the stop timer.');
    save({ ...plan, expiresAt: expiry, error: null });
  }
  async function arm(signal) {
    const s = await snapshot(signal);
    if (
      s.state !== 'playing' ||
      !s.current.queueItemId ||
      !s.current.uri ||
      !(s.current.duration > 0) ||
      !Number.isFinite(s.elapsed) ||
      s.elapsed >= s.current.duration
    )
      throw Error('Play a song with known playback timing first, then ask me to stop after it.');
    if (plan) await cancel(signal);
    const existing = await adapter().getStopTimer(signal);
    if (existing !== null && existing !== undefined)
      throw Error(
        'A music sleep timer is already set. Cancel that timer in Music Assistant before replacing it.',
      );
    plan = {
      playerId: playerId(),
      queueId: s.queueId,
      itemId: s.current.queueItemId,
      uri: s.current.uri,
      name: s.current.name,
      armedAt: now(),
      expiresAt: null,
    };
    try {
      await schedule(s, signal);
    } catch (e) {
      plan = null;
      throw e;
    }
    onEvent({
      action: 'music:stopAfterCurrent',
      outcome: 'confirmed',
      message: 'Music will stop after ' + s.current.name + '.',
    });
    return s;
  }
  async function sync(signal) {
    if (!plan) return;
    try {
      const s = await snapshot(signal),
        expiry = await adapter().getStopTimer(signal);
      // Another controller changed the timer. Relinquish ownership without touching it.
      if (expiry !== null && expiry !== undefined && !owns(expiry)) {
        save(null);
        return;
      }
      if (!same(s)) {
        // A gapless queue can expose its next item just before the whole-second
        // native timer fires. Keep that imminent timer instead of canceling it.
        if (
          s.player.id === plan.playerId &&
          s.queueId === plan.queueId &&
          owns(expiry) &&
          now() >= plan.expiresAt * 1000 - 2000
        )
          return;
        if (owns(expiry)) await adapter().clearStopTimer(signal);
        save(null);
        return;
      }
      if (plan.expiresAt !== null && now() >= plan.expiresAt * 1000 && expiry == null) {
        save(null);
        onEvent({
          action: 'music:stopAfterCurrent',
          outcome: s.state === 'playing' ? 'unverified' : 'confirmed',
          message:
            s.state === 'playing'
              ? 'The music stop timer expired; playback is not confirmed stopped.'
              : 'Music stopped after the requested song.',
        });
        return;
      }
      if (s.state !== 'playing') {
        if (owns(expiry)) await adapter().clearStopTimer(signal);
        if (plan.expiresAt !== null) save({ ...plan, expiresAt: null, error: null });
        return;
      }
      if (plan.expiresAt !== null && expiry == null) {
        save(null);
        return;
      } // Explicit external cancellation.
      const desired = now() / 1000 + Math.max(0, s.current.duration - s.elapsed);
      if (plan.expiresAt === null || Math.abs(desired - plan.expiresAt) > 2)
        await schedule(s, signal);
    } catch (e) {
      if (signal?.aborted) throw e;
      if (plan && !plan.error) {
        save({ ...plan, error: e.message });
        onEvent({ action: 'music:stopAfterCurrent', outcome: 'unverified', message: e.message });
      }
    }
  }
  return { arm, cancel, suspend, sync, status, active: () => !!plan };
}
module.exports = { createTrackStop };
