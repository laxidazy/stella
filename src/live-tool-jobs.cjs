const { randomUUID, createHash } = require('node:crypto');
function createToolJobs({ now = Date.now, limit = 100, retentionMs = 30 * 60000 } = {}) {
  const jobs = new Map(),
    keys = new Map();
  function prune() {
    for (const [id, j] of jobs)
      if (j.done && now() - j.finishedAt > retentionMs) {
        jobs.delete(id);
        keys.delete(j.key);
      }
  }
  function status(taskId) {
    prune();
    const j = jobs.get(taskId);
    if (!j)
      throw Error(
        'Task result is no longer available. Check recent tasks before repeating the command.',
      );
    return { taskId, done: j.done, ...(j.done ? { result: j.result } : { state: 'pending' }) };
  }
  function submit(input, run) {
    prune();
    if (typeof input.id !== 'string' || typeof input.call?.id !== 'string')
      throw Error('Invalid Live task identity.');
    const key = JSON.stringify([input.id, input.call.id]),
      fingerprint = createHash('sha256').update(JSON.stringify(input)).digest('hex'),
      prior = keys.get(key);
    if (prior) {
      const j = jobs.get(prior);
      if (j.fingerprint !== fingerprint)
        throw Error('A task ID was reused with different arguments.');
      return status(prior);
    }
    if (jobs.size >= limit)
      throw Error('The task result store is full. Wait before sending another command.');
    const pending = run(input);
    const taskId = randomUUID(),
      j = { key, fingerprint, done: false };
    jobs.set(taskId, j);
    keys.set(key, taskId);
    Promise.resolve(pending)
      .then(
        (result) => {
          j.result = result;
        },
        (error) => {
          j.result = { kind: 'command', error: error.message, reply: error.message, results: [] };
        },
      )
      .finally(() => {
        j.done = true;
        j.finishedAt = now();
      });
    return status(taskId);
  }
  return { submit, status };
}
module.exports = { createToolJobs };
