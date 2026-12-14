function readVolume(text) {
  const section = /- STREAM_MUSIC:\s*([\s\S]*?)(?=\n\s*- STREAM_|$)/.exec(text)?.[1];
  if (!section) throw Error('TV volume readback is unavailable.');
  const min = Number(/\bMin:\s*(\d+)/.exec(section)?.[1]),
    max = Number(/\bMax:\s*(\d+)/.exec(section)?.[1]);
  const devices = /\bDevices:\s*([^\r\n]+)/.exec(section)?.[1].trim();
  if (devices !== 'speaker')
    throw Error('Exact volume is currently supported for the TV speakers only.');
  let value = Number(/\bstreamVolume:\s*(\d+)/.exec(section)?.[1]);
  if (!Number.isFinite(value)) {
    if (devices !== 'speaker')
      throw Error('Exact volume is currently supported for the TV speakers only.');
    value = Number(/\(speaker\):\s*(\d+)/.exec(section)?.[1]);
  }
  if (
    !Number.isInteger(value) ||
    !Number.isInteger(min) ||
    !Number.isInteger(max) ||
    value < min ||
    value > max
  )
    throw Error('Could not verify the TV volume.');
  return { value, min, max };
}
function createVolumeControl(run, tvs) {
  const busy = new Set();
  async function get(tv) {
    if (!tvs[tv]) throw Error('Unknown TV');
    return readVolume(await run(['-s', tvs[tv], 'shell', 'dumpsys', 'audio']));
  }
  async function set(tv, target) {
    if (!Number.isInteger(target) || target < 0 || target > 100)
      throw Error('Choose a whole volume level from 0 to 100.');
    if (busy.has(tv)) throw Error('A volume adjustment is already running for this TV.');
    busy.add(tv);
    try {
      let state = await get(tv);
      if (target < state.min || target > state.max)
        throw Error(`This TV supports volume ${state.min}–${state.max}.`);
      let sent = 0,
        stalled = 0;
      while (state.value !== target && sent < 130) {
        const old = state.value,
          diff = target - old,
          count = Math.min(Math.abs(diff), 10);
        await run([
          '-s',
          tvs[tv],
          'shell',
          'input',
          'keyevent',
          ...Array(count).fill(diff > 0 ? 'KEYCODE_VOLUME_UP' : 'KEYCODE_VOLUME_DOWN'),
        ]);
        sent += count;
        await new Promise((resolve) => setTimeout(resolve, 300));
        state = await get(tv);
        if (state.value === old) stalled++;
        else stalled = 0;
        if (stalled >= 2)
          throw Error('The TV volume is not responding. Check external speakers or the remote.');
      }
      if (state.value !== target)
        throw Error(`Volume verification stopped at ${state.value}; requested ${target}.`);
      return { message: `Volume verified at ${state.value}.`, volume: state.value };
    } finally {
      busy.delete(tv);
    }
  }
  return { get, set };
}
module.exports = { readVolume, createVolumeControl };
