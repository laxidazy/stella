const { randomUUID } = require('node:crypto');
function createLiveTaskQueue({ limit = 20, now = Date.now } = {}) {
  const tasks = new Map(),
    recent = [];
  function run(task, controller, { label = 'Live device request' } = {}) {
    controller.signal.throwIfAborted();
    if (tasks.size >= limit)
      throw Error('Too many active Live tasks. Wait for one to finish or say stop.');
    const item = {
      id: randomUUID(),
      label: String(label).slice(0, 160),
      state: 'running',
      queuedAt: now(),
      startedAt: now(),
      controller,
    };
    tasks.set(item.id, item);
    const abort = () => {
      item.state = 'stopping';
    };
    controller.signal.addEventListener('abort', abort, { once: true });
    const report = (progress) => {
      if (controller.signal.aborted) return;
      item.stage = String(progress?.stage || 'working').slice(0, 50);
      item.detail = String(progress?.detail || '').slice(0, 240);
      if (Number.isInteger(progress?.completed)) item.completed = progress.completed;
      if (Number.isInteger(progress?.total)) item.total = progress.total;
      item.updatedAt = now();
    };
    return Promise.resolve()
      .then(() => {
        controller.signal.throwIfAborted();
        report({ stage: 'checking', detail: 'Checking this task and its prerequisites.' });
        return task(report);
      })
      .then(
        (value) => {
          item.state = value.canceled
            ? 'canceled'
            : value.results?.some((r) => !r.ok) || value.error
              ? 'failed'
              : 'completed';
          item.reply = value.reply;
          item.results = value.results;
          return value;
        },
        (error) => {
          item.state = controller.signal.aborted ? 'canceled' : 'failed';
          item.reply = error.message;
          throw error;
        },
      )
      .finally(() => {
        controller.signal.removeEventListener('abort', abort);
        tasks.delete(item.id);
        recent.unshift({
          id: item.id,
          label: item.label,
          state: item.state,
          queuedAt: item.queuedAt,
          finishedAt: now(),
          reply: item.reply,
          results: item.results,
        });
        recent.splice(20);
      });
  }
  function stop() {
    let count = 0;
    for (const item of [...tasks.values()])
      if (!item.controller.signal.aborted) {
        count++;
        item.controller.abort(
          new DOMException(
            'Stopped by your explicit request. Commands already sent may still be in effect.',
            'AbortError',
          ),
        );
      }
    return {
      count,
      message: count
        ? 'Stopping ' + count + ' live task(s). Commands already sent may still be in effect.'
        : 'No Live tasks are active.',
    };
  }
  return {
    run,
    stop,
    active: () => tasks.size > 0,
    status: () => ({
      mode: 'concurrent',
      limit,
      tasks: [...tasks.values()].map(
        ({
          id,
          label,
          state,
          queuedAt,
          startedAt,
          stage,
          detail,
          completed,
          total,
          updatedAt,
        }) => ({
          id,
          label,
          state,
          queuedAt,
          startedAt,
          stage,
          detail,
          completed,
          total,
          updatedAt,
          elapsedMs: Math.max(0, now() - startedAt),
          waitingMs: 0,
        }),
      ),
      recent: structuredClone(recent),
    }),
  };
}
module.exports = { createLiveTaskQueue };
