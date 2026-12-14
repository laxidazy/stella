// Short resource locks. Independent devices never share a waiting tail.
function createActionQueue(
  targets = ['top', 'bottom', 'xbox'],
  { perTargetLimit = 20, totalLimit = 48, waitMs = 300000 } = {},
) {
  const jobs = new Map(),
    held = new Set(),
    versions = Object.fromEntries(targets.map((t) => [t, 0]));
  let nextId = 0;
  function pump() {
    for (const job of [...jobs.values()]
      .filter((j) => j.state === 'queued')
      .sort((a, b) => b.priority - a.priority || Number(a.id) - Number(b.id))) {
      if (job.targets.some((t) => held.has(t))) continue;
      if (
        [...jobs.values()].some(
          (j) =>
            j !== job &&
            j.state === 'queued' &&
            j.targets.some((t) => job.targets.includes(t)) &&
            (j.priority > job.priority ||
              (j.priority === job.priority && Number(j.id) < Number(job.id))),
        )
      )
        continue;
      job.state = 'running';
      clearTimeout(job.timer);
      for (const t of job.targets) held.add(t);
      const release = () => {
        jobs.delete(job.id);
        for (const t of job.targets) held.delete(t);
        job.cleanup();
        pump();
      };
      Promise.resolve()
        .then(() => {
          job.controller.signal.throwIfAborted();
          return job.task(job.controller.signal);
        })
        .then((value) => {
          job.controller.signal.throwIfAborted();
          return value;
        })
        .then(
          (value) => {
            release();
            job.resolve(value);
          },
          (error) => {
            release();
            job.reject(error);
          },
        );
    }
  }
  function cancelJob(job, error) {
    if (job.controller.signal.aborted) return false;
    job.controller.abort(error);
    if (job.state === 'queued') {
      job.state = 'canceled';
      jobs.delete(job.id);
      clearTimeout(job.timer);
      job.cleanup();
      job.reject(error);
      pump();
    } else job.state = 'stopping';
    return true;
  }
  function group(tvs, task, options = {}) {
    if (options.signal?.aborted) return Promise.reject(options.signal.reason);
    const selected = [...new Set(tvs)];
    if (!selected.length || selected.some((t) => !Object.hasOwn(versions, t)))
      return Promise.reject(Error('Unknown device'));
    const active = [...jobs.values()];
    if (
      active.length >= totalLimit ||
      selected.some((t) => active.filter((j) => j.targets.includes(t)).length >= perTargetLimit)
    )
      return Promise.reject(
        Object.assign(
          Error('Too many actions are using this device. Wait briefly or stop active tasks.'),
          { code: 'QUEUE_FULL' },
        ),
      );
    const controller = new AbortController();
    let resolve, reject;
    const result = new Promise((r, j) => {
      resolve = r;
      reject = j;
    });
    const job = {
      id: String(++nextId),
      targets: selected,
      task,
      resolve,
      reject,
      state: 'queued',
      label: options.label || 'Device action',
      kind: options.kind || 'command',
      cancelable: options.cancelable !== false,
      priority: Number(options.priority) || 0,
      controller,
    };
    const abort = () =>
      cancelJob(job, options.signal.reason || new DOMException('Request stopped.', 'AbortError'));
    job.cleanup = () => options.signal?.removeEventListener('abort', abort);
    options.signal?.addEventListener('abort', abort, { once: true });
    job.timer = setTimeout(() => {
      if (job.state === 'queued')
        cancelJob(
          job,
          new DOMException(
            'This action expired while waiting for the same device. No action was sent.',
            'TimeoutError',
          ),
        );
    }, waitMs);
    job.timer.unref?.();
    jobs.set(job.id, job);
    pump();
    return result;
  }
  const pending = (tv) => [...jobs.values()].filter((j) => j.targets.includes(tv)).length;
  const run = (tv, task, options) => group([tv], task, options);
  function track(tvs, task, options = {}) {
    if (options.signal?.aborted) return Promise.reject(options.signal.reason);
    const selected = [...new Set(tvs)];
    if (selected.some((t) => !Object.hasOwn(versions, t)))
      return Promise.reject(Error('Unknown device'));
    if (jobs.size >= totalLimit) return Promise.reject(Error('Too many active device actions.'));
    const controller = new AbortController(),
      job = {
        id: String(++nextId),
        targets: selected,
        state: 'running',
        kind: options.kind || 'plan',
        label: options.label || 'Device task',
        cancelable: true,
        controller,
      };
    const abort = () => cancelJob(job, options.signal.reason);
    job.cleanup = () => options.signal?.removeEventListener('abort', abort);
    options.signal?.addEventListener('abort', abort, { once: true });
    jobs.set(job.id, job);
    return Promise.resolve()
      .then(() => {
        controller.signal.throwIfAborted();
        return task(controller.signal);
      })
      .finally(() => {
        job.cleanup();
        jobs.delete(job.id);
      });
  }
  function cancel(tv, scope = 'all', kind) {
    const selected =
      tv === 'both'
        ? targets
        : tv === 'bottom' && targets.includes('xbox')
          ? ['bottom', 'xbox']
          : [tv];
    if (
      selected.some((t) => !Object.hasOwn(versions, t)) ||
      !['all', 'queued', 'running'].includes(scope)
    )
      throw Error('Choose a TV and cancellation scope.');
    for (const t of selected) versions[t]++;
    let count = 0;
    for (const job of [...jobs.values()])
      if (
        job.cancelable &&
        job.targets.some((t) => selected.includes(t)) &&
        (!kind || job.kind === kind) &&
        (scope === 'all' || job.state === scope)
      )
        if (
          cancelJob(
            job,
            Object.assign(new Error('Canceled. Commands already sent remain in effect.'), {
              name: 'AbortError',
              code: 'CANCELED',
            }),
          )
        )
          count++;
    return count;
  }
  return {
    run,
    group,
    track,
    cancel,
    pending,
    version: (tv) => versions[tv],
    list: () =>
      [...jobs.values()]
        .filter((j) => j.cancelable)
        .map(({ id, targets, state, label, kind }) => ({ id, targets, state, label, kind })),
    tryRun(tv, task, options = {}) {
      return pending(tv) && !options.priority
        ? Promise.resolve(null)
        : run(tv, task, { cancelable: false, kind: 'background', ...options });
    },
    status: () => Object.fromEntries(targets.map((t) => [t, pending(t)])),
  };
}
module.exports = { createActionQueue };
