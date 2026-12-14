const FIVE_MINUTES = 5 * 60 * 1000;
function createLifecycle(now = Date.now, timeout = FIVE_MINUTES, leaseMs = 90000) {
  const tabs = new Map();
  let deadline = now() + timeout;
  function prune() {
    let lastExpired = 0;
    for (const [id, at] of tabs)
      if (now() - at >= leaseMs) {
        tabs.delete(id);
        lastExpired = Math.max(lastExpired, at + leaseMs);
      }
    if (lastExpired && !tabs.size) deadline = lastExpired + timeout;
  }
  return {
    heartbeat(id) {
      prune();
      tabs.set(id, now());
    },
    close(id) {
      prune();
      if (!tabs.delete(id)) return;
      if (!tabs.size) deadline = now() + timeout;
    },
    expired() {
      prune();
      return !tabs.size && now() >= deadline;
    },
    dashboardOpen() {
      prune();
      return tabs.size > 0;
    },
  };
}
module.exports = { createLifecycle, FIVE_MINUTES };
