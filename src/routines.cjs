const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { STATE, load, write } = require('./storage.cjs');
const { validatePlan } = require('./ai-controls.cjs');
const normalize = (s) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
function createRoutines({ file = path.join(STATE, 'routines.json') } = {}) {
  let routines = load(file, [
    {
      id: 'night-mode',
      name: 'Night mode',
      steps: require('./night-mode.cjs').nightModePlan().steps,
    },
  ]);
  if (!Array.isArray(routines)) throw Error('Invalid routines file.');
  function validate(name, steps) {
    if (typeof name !== 'string' || !name.trim() || name.length > 80 || !steps?.length)
      throw Error('Give the routine a name and at least one step.');
    validatePlan({ message: name, steps });
    if (steps.some((s) => ['sleepSet', 'sleepCancel', 'routineRun'].includes(s.action)))
      throw Error('Timers and nested routines must be separate requests.');
  }
  function save({ id, name, steps }) {
    validate(name, steps);
    const existing = routines.find((r) => r.id === id);
    if (id && !existing) throw Error('Routine not found.');
    if (routines.some((r) => r.id !== id && normalize(r.name) === normalize(name)))
      throw Error('A routine already has that name.');
    if (!existing && routines.length >= 50) throw Error('The routine limit is 50.');
    const item = {
      id: existing?.id || randomUUID(),
      name: name.trim(),
      steps: structuredClone(steps),
    };
    routines = existing ? routines.map((r) => (r.id === id ? item : r)) : [...routines, item];
    write(file, routines);
    return item;
  }
  function get(idOrName) {
    const item =
      routines.find((r) => r.id === idOrName) ||
      routines.find((r) => normalize(r.name) === normalize(String(idOrName)));
    if (!item) throw Error('Routine not found. Create it in the dashboard first.');
    validate(item.name, item.steps);
    return structuredClone(item);
  }
  return {
    list: () => structuredClone(routines),
    save,
    get,
    remove(id) {
      if (!routines.some((r) => r.id === id)) throw Error('Routine not found.');
      routines = routines.filter((r) => r.id !== id);
      write(file, routines);
    },
  };
}
function routinePlan(routine) {
  const plan = validatePlan({
    message: routine.name,
    execution: 'concurrent',
    steps: structuredClone(routine.steps),
  });
  if (
    !plan.steps.length ||
    plan.steps.some((s) => ['sleepSet', 'sleepCancel', 'routineRun'].includes(s.action))
  )
    throw Error('That routine has invalid or nested steps. Review it in Manage routines.');
  return plan;
}
function resolveRoutineRequest(text, names = []) {
  const clean = normalize(text).replace(
    /^(?:(?:hey )?stella )?(?:(?:please|can you|could you|would you) )*/,
    '',
  );
  const match = /^(run|start|activate) (.+)$/.exec(clean);
  if (!match) return null;
  const named = match[2].replace(/^(?:the|my) /, '');
  if (match[1] !== 'run' && !/^routine | (?:routine|setup)$/.test(named)) return null;
  const query = named.replace(/^routine /, '');
  const matches = names.filter((name) => {
    const key = normalize(name);
    return query === key || query === key + ' routine' || query === key + ' setup';
  });
  return matches.length === 1 ? { tv: 'both', action: 'routineRun', url: matches[0] } : null;
}
module.exports = { createRoutines, routinePlan, resolveRoutineRequest };
