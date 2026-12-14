const fs = require('node:fs'),
  path = require('node:path'),
  http = require('node:http'),
  { spawn } = require('node:child_process');
const { graph, choose, makeAudio } = require('./audio.cjs');
function createNative({
  home = process.env.HOME,
  appDir = process.env.STELLA_APP_DIR || path.resolve(__dirname, '../src'),
  createClient,
  getGraph = graph,
  fetcher = fetch,
  launch = spawn,
} = {}) {
  const createLive = createClient || require(path.join(appDir, 'stella-live.js')).createLive;
  const configFile = path.join(home, '.config/stella/native.json');
  let config = {
    model: 'gpt-6.1-sol',
    microphone: '',
    speaker: '',
    wakeEnabled: false,
    halfDuplex: true,
    ...(fs.existsSync(configFile) ? JSON.parse(fs.readFileSync(configFile)) : {}),
  };
  let live = null,
    state = { active: false, message: 'Standby. No microphone is opened automatically.' },
    lastMemory = null,
    lastResult = null,
    wake = null,
    starting = false,
    retryAt = 0;
  function save() {
    fs.mkdirSync(path.dirname(configFile), { recursive: true, mode: 0o700 });
    const temp = configFile + '.tmp';
    fs.writeFileSync(temp, JSON.stringify(config, null, 2), { mode: 0o600 });
    fs.renameSync(temp, configFile);
  }
  async function api(route, body) {
    const r = await fetcher('http://localhost:8765/api/' + route, {
      ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}),
      headers: { Origin: 'http://localhost:8765', 'Content-Type': 'application/json' },
      signal: AbortSignal.timeout(15000),
    });
    const d = await r.json();
    if (!r.ok) throw Error(d.error || 'Stella server unavailable.');
    return d;
  }
  function hardware() {
    const g = getGraph();
    return {
      ...g,
      speaker: choose(g.sinks, config.speaker, /respeaker|xvf3800|speaker/i),
      microphone: choose(g.sources, config.microphone, /respeaker|xvf3800/i),
    };
  }
  function wakeStop() {
    if (wake) {
      const previous = wake;
      wake = null;
      previous.capture?.kill();
      previous.worker?.kill();
    }
  }
  async function focus(active) {
    try {
      await api('music/focus', { clientId: 'stella_native_voice', active });
    } catch {}
  }
  async function start({ microphone = true, text = '', oneShot = false } = {}) {
    if (starting) throw Error('Voice is already starting.');
    if (live?.isActive()) throw Error('End the current conversation first.');
    const hw = hardware();
    if (!hw.speaker) throw Error('No speaker output is available.');
    if (microphone && !hw.microphone) throw Error('Waiting for the selected microphone.');
    starting = true;
    wakeStop();
    try {
      const audio = makeAudio({
        sink: hw.speaker.name,
        source: hw.microphone?.name,
        halfDuplex: config.halfDuplex,
        onFailure: (message) => live?.end(message),
      });
      live = createLive({
        ...audio,
        fetcher: (url, options) =>
          fetcher('http://localhost:8765' + url, {
            ...options,
            headers: { ...options?.headers, Origin: 'http://localhost:8765' },
          }),
        getControlContext: () => ({ model: config.model, webEnabled: true, defaultTv: 'bottom' }),
        onState: (s) => {
          state = s;
          focus(!!s.active);
          if (!s.active) retryAt = Date.now() + 3000;
        },
        onMemory: (r) => {
          lastMemory = { saved: r.saved, reason: r.reason };
        },
        onControl: (r) => {
          lastResult = { reply: r.reply, error: r.error };
        },
      });
      if (!(await live.start({ microphone, text, oneShot }))) throw Error(state.message);
    } finally {
      starting = false;
    }
  }
  function wakeCheck() {
    if (!config.wakeEnabled || starting || live?.isActive() || wake || Date.now() < retryAt) return;
    let hw;
    try {
      hw = hardware();
    } catch {
      return;
    }
    if (!hw.microphone || !hw.speaker) return;
    const python = path.join(__dirname, 'wake-runtime/bin/python'),
      model = path.join(__dirname, 'wake-model/vosk-model-small-en-us-0.15');
    if (!fs.existsSync(python) || !fs.existsSync(model)) {
      state.message = 'Wake-word files are not installed.';
      return;
    }
    const session = {};
    wake = session;
    let output = '';
    session.worker = launch(python, [path.join(__dirname, 'wake.py'), model], {
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    session.capture = launch(
      'pw-cat',
      [
        '--record',
        '--raw',
        '--rate',
        '16000',
        '--channels',
        '1',
        '--format',
        's16',
        '--target',
        hw.microphone.name,
        '-',
      ],
      { stdio: ['ignore', 'pipe', 'ignore'] },
    );
    const failed = () => {
      if (wake === session) {
        wakeStop();
        retryAt = Date.now() + 30000;
        state.message = 'Wake listener disconnected; retrying.';
      }
    };
    session.capture.stdout.pipe(session.worker.stdin);
    session.worker.stdin.on('error', failed);
    for (const child of [session.capture, session.worker]) {
      child.on('error', failed);
      child.on('exit', failed);
    }
    session.worker.stderr.on('data', () => {});
    session.worker.stdout.on('data', (chunk) => {
      output += chunk;
      let i;
      while ((i = output.indexOf('\n')) >= 0) {
        const line = output.slice(0, i);
        output = output.slice(i + 1);
        if (line === 'STELLA_WAKE' && wake === session) {
          wakeStop();
          start().catch((e) => {
            state.message = e.message;
            retryAt = Date.now() + 30000;
          });
        }
      }
    });
    state.message = 'Listening locally for Stella.';
  }
  const interval = setInterval(() => {
    wakeCheck();
    if (state.active) focus(true);
  }, 2500);
  const allowed = () => ['http://localhost:' + server.address()?.port];
  const server = http.createServer(async (req, res) => {
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    res.setHeader('Referrer-Policy', 'no-referrer');
    const json = (status, data) => {
      res.writeHead(status, {
        'Content-Type': 'application/json',
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
      });
      res.end(JSON.stringify(data));
    };
    try {
      const site = req.headers['sec-fetch-site'];
      if (
        (req.url !== '/' && site && !['same-origin', 'none'].includes(site)) ||
        !allowed().some((value) => new URL(value).host === req.headers.host)
      ) {
        json(403, { error: 'Invalid host' });
        return;
      }
      if (req.method === 'GET' && req.url === '/') {
        res.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-store',
          'Content-Security-Policy':
            "default-src 'self'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'",
        });
        res.end(fs.readFileSync(path.join(__dirname, 'index.html')));
        return;
      }
      if (req.method === 'GET' && req.url === '/status') {
        let hw;
        try {
          hw = hardware();
        } catch {
          hw = { sinks: [], sources: [] };
        }
        json(200, {
          state,
          config,
          hardware: hw,
          starting,
          wakeListening: !!wake,
          lastMemory,
          lastResult,
        });
        return;
      }
      if (req.method !== 'POST' || !allowed().includes(req.headers.origin)) {
        json(403, { error: 'Use the local Stella voice page.' });
        return;
      }
      let raw = '';
      for await (const chunk of req) {
        raw += chunk;
        if (raw.length > 5000) throw Error('Request too large.');
      }
      const input = JSON.parse(raw || '{}');
      if (req.url === '/start') await start();
      else if (req.url === '/reply') {
        if (typeof input.text !== 'string' || !input.text.trim() || input.text.length > 1000)
          throw Error('Enter up to 1000 characters.');
        if (starting)
          throw Error('Voice is still connecting. Wait until it is ready, then send your message.');
        if (live?.isActive()) {
          if (!live.sendText(input.text))
            throw Error('The voice session is not ready to receive that message. Please retry.');
        } else await start({ microphone: false, text: input.text, oneShot: false });
      } else if (req.url === '/end') {
        wakeStop();
        live?.end();
        retryAt = Date.now() + 3000;
      } else if (req.url === '/stop')
        await (live || { stopCommands: () => api('stella/live/tasks/stop', {}) }).stopCommands();
      else if (req.url === '/config') {
        const next = { ...config };
        if (typeof input.wakeEnabled === 'boolean') next.wakeEnabled = input.wakeEnabled;
        if (input.model) {
          const catalog = await api('auth/models', {});
          if (!catalog.models.some((m) => m.id === input.model))
            throw Error('Choose an available ChatGPT model.');
          next.model = input.model;
        }
        const previous = config;
        config = next;
        try {
          save();
        } catch (e) {
          config = previous;
          throw e;
        }
        if (!config.wakeEnabled) wakeStop();
      } else {
        json(404, { error: 'Unknown route' });
        return;
      }
      json(200, { ok: true });
    } catch (e) {
      json(400, { error: e.message });
    }
  });
  async function close() {
    clearInterval(interval);
    wakeStop();
    live?.end('Pi voice service stopped; accepted tasks continue.');
    await focus(false);
    await new Promise((resolve) => {
      server.close(resolve);
      server.closeIdleConnections?.();
    });
  }
  return {
    server,
    close,
    listen: (port = 8768) => new Promise((resolve) => server.listen(port, 'localhost', resolve)),
  };
}
if (require.main === module) {
  const service = createNative();
  service.listen().then(() => console.log('Stella native voice ready on loopback port8768.'));
  const stop = () => {
    const deadline = setTimeout(() => process.exit(0), 3000);
    deadline.unref();
    service.close().then(() => process.exit(0));
  };
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
}
module.exports = { createNative };
