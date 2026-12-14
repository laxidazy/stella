// Dependency scheduling is separate from device locks and automatic ad skipping.
function orderedText(text) {
  return /\b(?:then|before|after|afterwards|once|when|sequentially|one at a time|in (?:that|this) order)\b/i.test(
    String(text || '').replace(/["“][\s\S]*?["”]/g, ''),
  );
}
function withExecutionOrder(plan, text) {
  return { ...plan, execution: orderedText(text) ? 'ordered' : plan.execution || 'concurrent' };
}
function resources(step) {
  return step.action === 'xboxLaunch'
    ? ['xbox', 'bottom']
    : step.action.startsWith('xbox')
      ? ['xbox']
      : step.tv === 'both'
        ? ['top', 'bottom']
        : [step.tv];
}
function prepareSteps(steps, { ordered = false } = {}) {
  if (ordered) return steps.map((s) => ({ ...s }));
  const prepared = [];
  let segment = [];
  function flush() {
    // Wake prerequisites start first, including in older routines that list HDMI first.
    const wakes = segment.filter((s) => ['powerOn', 'xboxPowerOn'].includes(s.action)),
      rest = segment.filter((s) => !['powerOn', 'xboxPowerOn'].includes(s.action));
    const gaming =
      wakes.some((s) => s.action === 'xboxPowerOn') &&
      rest.some((s) => s.tv === 'bottom' && s.action === 'inputSet' && s.query === 'hdmi1');
    if (gaming && !wakes.some((s) => ['bottom', 'both'].includes(s.tv) && s.action === 'powerOn'))
      wakes.push({ tv: 'bottom', action: 'powerOn', count: 1, query: '' });
    prepared.push(...wakes, ...rest);
    segment = [];
  }
  for (const step of steps) {
    // Never move a later wake ahead of an explicit shutdown in a restart routine.
    if (['powerDown', 'xboxPowerDown'].includes(step.action)) {
      flush();
      prepared.push({ ...step });
    } else segment.push({ ...step });
  }
  flush();
  return prepared;
}
function compileNodes(steps, { ordered = false } = {}) {
  const nodes = [],
    last = new Map();
  let barrier = [],
    lastXboxWake;
  for (const step of steps) {
    const group = [];
    for (const tv of step.tv === 'both' && !step.action.startsWith('xbox')
      ? ['top', 'bottom']
      : [step.tv]) {
      const item = { ...step, tv },
        keys = resources(item),
        deps = new Set(ordered ? barrier : []);
      for (const key of keys) if (last.has(key)) deps.add(last.get(key));
      if (
        item.action === 'inputSet' &&
        item.tv === 'bottom' &&
        item.query === 'hdmi1' &&
        lastXboxWake !== undefined
      )
        deps.add(lastXboxWake);
      const node = { id: nodes.length, step: item, resources: keys, deps: [...deps] };
      nodes.push(node);
      group.push(node.id);
      for (const key of keys) last.set(key, node.id);
      if (item.action === 'xboxPowerOn') lastXboxWake = node.id;
    }
    if (ordered) barrier = group;
  }
  return nodes;
}
function compileGroups(groups, { ordered = false } = {}) {
  const steps = groups.flatMap((g) => g.steps),
    nodes = compileNodes(steps);
  let cursor = 0,
    previousGroup = [];
  const width = (step) => (step.tv === 'both' && !step.action.startsWith('xbox') ? 2 : 1);
  for (const group of groups) {
    const groupIds = [],
      barrier = ordered ? previousGroup : [];
    let previousStep = [];
    for (const step of group.steps) {
      const current = nodes.slice(cursor, cursor + width(step));
      cursor += current.length;
      for (const node of current)
        node.deps = [
          ...new Set([...node.deps, ...barrier, ...(group.ordered ? previousStep : [])]),
        ];
      previousStep = current.map((n) => n.id);
      groupIds.push(...previousStep);
    }
    if (groupIds.length) previousGroup = groupIds;
  }
  return nodes;
}
async function runGraph(nodes, run, { signal, onProgress } = {}) {
  const results = new Array(nodes.length),
    active = new Map(),
    promises = [];
  const notify = () =>
    onProgress?.({
      results: structuredClone(results.filter(Boolean)),
      current: active.values().next().value || null,
      active: structuredClone([...active.values()]),
      total: nodes.length,
    });
  for (const node of nodes) {
    promises[node.id] = (async () => {
      const parents = await Promise.all(node.deps.map((id) => promises[id]));
      const stopped = signal?.aborted,
        blocked = parents.some(
          (r) => r.ok === false || r.blocked || r.confirmation === 'unverified',
        );
      if (stopped || blocked) {
        const result = {
          tv: node.step.tv,
          action: node.step.action,
          ok: false,
          confirmation: 'unverified',
          blocked: true,
          canceled: stopped,
          error: stopped
            ? 'Stopped before this action was sent.'
            : 'Not run because a required earlier action did not succeed.',
        };
        results[node.id] = result;
        notify();
        return result;
      }
      active.set(node.id, { tv: node.step.tv, action: node.step.action });
      notify();
      try {
        const value = await run(node.step, node);
        results[node.id] = value;
        return value;
      } catch (e) {
        const result = {
          tv: node.step.tv,
          action: node.step.action,
          ok: false,
          confirmation: 'unverified',
          error: signal?.aborted ? signal.reason?.message || 'Stopped.' : e.message,
        };
        results[node.id] = result;
        return result;
      } finally {
        active.delete(node.id);
        notify();
      }
    })();
  }
  await Promise.all(promises);
  return { results: results.filter(Boolean), canceled: !!signal?.aborted };
}
module.exports = {
  orderedText,
  withExecutionOrder,
  resources,
  prepareSteps,
  compileNodes,
  compileGroups,
  runGraph,
};
