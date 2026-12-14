// Local CPU speech. Audio and reply text stay in memory and are never logged.
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { createHash } = require('node:crypto');
const VOICES = [
  ['af_heart', 'Heart · American English'],
  ['af_bella', 'Bella · American English'],
  ['af_sarah', 'Sarah · American English'],
  ['bf_emma', 'Emma · British English'],
  ['bf_isabella', 'Isabella · British English'],
  ['am_michael', 'Michael · American English'],
].map(([id, name]) => ({ id, name }));
function validate(input = {}) {
  if (typeof input.text !== 'string' || !input.text.trim() || input.text.length > 500)
    throw Error('Speech needs 1–500 characters.');
  const voice = input.voice || 'af_heart';
  if (!VOICES.some((v) => v.id === voice)) throw Error('Choose an installed neural voice.');
  const speed = input.speed === undefined ? 1 : input.speed;
  if (typeof speed !== 'number' || !Number.isFinite(speed) || speed < 0.7 || speed > 1.4)
    throw Error('Speaking speed must be between 0.7 and 1.4.');
  return { text: input.text.trim(), voice, speed };
}
function createVoice({ directory = __dirname, spawnWorker = spawn, timeoutMs = 90000 } = {}) {
  const python = path.join(
    directory,
    'stella-voice-runtime',
    process.platform === 'win32' ? 'Scripts' : 'bin',
    process.platform === 'win32' ? 'python.exe' : 'python',
  );
  const model = path.join(directory, 'stella-voice-models', 'kokoro-v1.0.cpu-int8.onnx');
  let worker = null,
    ready = false,
    closed = false,
    active = null,
    queue = [],
    serial = 0,
    last = null,
    cacheBytes = 0;
  const cache = new Map();
  function cacheKey(input) {
    return createHash('sha256').update(JSON.stringify(input)).digest('hex');
  }
  function pruneCache() {
    for (const [key, item] of cache)
      if (item.expires < Date.now() || cache.size > 24 || cacheBytes > 4 * 1024 * 1024) {
        cache.delete(key);
        cacheBytes -= item.value.audio.length;
      }
  }
  function remember(input, value) {
    if (input.text.length > 160 || value.audio.length > 1024 * 1024) return;
    const key = cacheKey(input),
      old = cache.get(key);
    if (old) cacheBytes -= old.value.audio.length;
    cache.delete(key);
    cache.set(key, { expires: Date.now() + 300000, value });
    cacheBytes += value.audio.length;
    pruneCache();
  }
  const installed = () =>
    [python, model, path.join(directory, 'stella-voice-models', 'voices-v1.0.bin')].every((p) =>
      fs.existsSync(p),
    );
  function status() {
    return {
      engine: 'Kokoro local neural voice',
      installed: installed(),
      ready,
      busy: !!active,
      voices: VOICES,
      defaultVoice: 'af_heart',
      last,
    };
  }
  function warm() {
    if (!closed && !worker && installed()) start();
    return status();
  }
  function finish(job, error, value) {
    clearTimeout(job.timer);
    job.signal?.removeEventListener('abort', job.abort);
    error ? job.reject(error) : job.resolve(value);
  }
  function discardWorker() {
    const old = worker;
    worker = null;
    ready = false;
    if (old) {
      old.stdin.destroy();
      old.kill();
    }
  }
  function fail(error) {
    discardWorker();
    if (active) {
      const job = active;
      active = null;
      finish(job, error);
    }
    pump();
  }
  function start() {
    let child;
    try {
      child = spawnWorker(python, ['-u', path.join(directory, 'stella-voice-worker.py')], {
        cwd: directory,
        windowsHide: true,
        stdio: ['pipe', 'pipe', 'pipe'],
        env: { ...process.env, OMP_NUM_THREADS: '2', OPENBLAS_NUM_THREADS: '2' },
      });
    } catch {
      fail(Error('Could not start the local voice runtime.'));
      return;
    }
    worker = child;
    let buffer = '';
    child.on('error', () => {
      if (worker === child)
        fail(Error('Local voice could not start. Check the voice installation.'));
    });
    child.on('exit', () => {
      if (worker === child) fail(Error('The local voice stopped. Try Preview voice again.'));
    });
    child.stdin.on('error', () => {
      if (worker === child) fail(Error('Local voice connection was interrupted.'));
    });
    child.stderr.on('data', () => {}); // Libraries may print diagnostics; never retain reply content.
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      if (worker !== child) return;
      buffer += chunk;
      if (buffer.length > 8000000) {
        fail(Error('Local voice returned too much audio.'));
        return;
      }
      let end;
      while ((end = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, end);
        buffer = buffer.slice(end + 1);
        let data;
        try {
          data = JSON.parse(line);
        } catch {
          fail(Error('Invalid local voice response.'));
          return;
        }
        if (data.ready) {
          ready = true;
          send();
          continue;
        }
        if (!active || data.id !== active.id) continue;
        const job = active;
        active = null;
        if (data.error) finish(job, Error('Local speech generation failed. Try a shorter reply.'));
        else {
          const audio = Buffer.from(data.audio || '', 'base64');
          if (
            audio.length < 44 ||
            audio.toString('ascii', 0, 4) !== 'RIFF' ||
            audio.toString('ascii', 8, 12) !== 'WAVE'
          )
            finish(job, Error('Local voice returned invalid audio.'));
          else {
            last = {
              voice: job.input.voice,
              generationMs: data.ms,
              audioSeconds: data.seconds,
              cached: false,
            };
            const value = { audio, ...last };
            remember(job.input, value);
            finish(job, null, value);
          }
        }
        pump();
      }
    });
  }
  function send() {
    if (ready && active)
      worker.stdin.write(JSON.stringify({ id: active.id, ...active.input }) + '\n');
  }
  function pump() {
    if (closed || active || !queue.length) return;
    active = queue.shift();
    active.timer = setTimeout(
      () => fail(Error('Local speech took too long. Try again with a shorter reply.')),
      timeoutMs,
    );
    if (worker) send();
    else start();
  }
  function synthesize(input, { signal } = {}) {
    input = validate(input);
    if (closed) throw Error('Local voice is shutting down.');
    if (!installed()) throw Error('Local neural voice is not installed. See STELLA-VOICE.md.');
    signal?.throwIfAborted();
    pruneCache();
    const cached = cache.get(cacheKey(input));
    if (cached) {
      last = {
        voice: input.voice,
        generationMs: 0,
        audioSeconds: cached.value.audioSeconds,
        cached: true,
      };
      return Promise.resolve({ ...cached.value, ...last });
    }
    if (queue.length >= 4) throw Error('Stella is busy speaking. Try again shortly.');
    return new Promise((resolve, reject) => {
      const job = { id: ++serial, input, signal, resolve, reject };
      job.abort = () => {
        const error = signal.reason || new DOMException('Speech stopped.', 'AbortError');
        if (active === job) {
          discardWorker();
          active = null;
          finish(job, error);
          pump();
        } else {
          queue = queue.filter((j) => j !== job);
          finish(job, error);
        }
      };
      signal?.addEventListener('abort', job.abort, { once: true });
      queue.push(job);
      pump();
    });
  }
  function close() {
    closed = true;
    discardWorker();
    cache.clear();
    cacheBytes = 0;
    const jobs = [...(active ? [active] : []), ...queue];
    active = null;
    queue = [];
    for (const job of jobs) finish(job, Error('Local voice closed.'));
  }
  return { status, synthesize, warm, close, active: () => !!active || !!queue.length };
}
module.exports = { createVoice, validate, VOICES };
