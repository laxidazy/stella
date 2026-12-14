const path = require('node:path');
const { spawn } = require('node:child_process');
// One resident OCR engine, with short serialized requests shared by both TVs.
// Screenshots are still captured independently on each TV.
function createAdScreenReader({ start = spawn, timeoutMs = 10000 } = {}) {
  if (process.platform !== 'win32') {
    let tail = Promise.resolve(),
      closed = false;
    return {
      read(file) {
        const task = tail.then(() => {
          if (closed) throw Error('Ad reader is closed.');
          return require('./screen-reader.cjs').readScreen(file);
        });
        tail = task.catch(() => {});
        return task;
      },
      close() {
        closed = true;
      },
    };
  }
  let child = null,
    tail = Promise.resolve(),
    pending = null,
    sequence = 0,
    closed = false;
  function stop(error) {
    const current = child;
    child = null;
    if (pending) {
      const request = pending;
      pending = null;
      clearTimeout(request.timer);
      request.reject(error);
    }
    if (current) current.kill();
  }
  function ensure() {
    if (child) return child;
    const process = start(
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-ExecutionPolicy',
        'Bypass',
        '-File',
        path.join(__dirname, 'read-ad-screen.ps1'),
      ],
      { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] },
    );
    child = process;
    let buffer = '',
      diagnostic = '';
    process.stdout.setEncoding('utf8');
    process.stderr.setEncoding('utf8');
    process.stderr.on('data', (data) => {
      diagnostic = (diagnostic + data).slice(-1200);
    });
    process.stdout.on('data', (data) => {
      buffer += data;
      if (buffer.length > 1000000) {
        if (child === process) stop(Error('Ad reader response exceeded its limit.'));
        return;
      }
      let split;
      while ((split = buffer.indexOf('\n')) !== -1) {
        const line = buffer.slice(0, split).trim();
        buffer = buffer.slice(split + 1);
        if (!line) continue;
        try {
          const result = JSON.parse(Buffer.from(line, 'base64').toString('utf8'));
          if (!pending || result.id !== pending.id) continue;
          const request = pending;
          pending = null;
          clearTimeout(request.timer);
          if (result.error) request.reject(Error(result.error));
          else if (!result.screen || !Array.isArray(result.screen.lines))
            request.reject(Error('Invalid ad reader response.'));
          else request.resolve(result.screen);
        } catch (e) {
          if (child === process) stop(Error('Could not decode the ad reader response.'));
        }
      }
    });
    process.on('error', (e) => {
      if (child === process) stop(e);
    });
    process.stdin.on('error', (e) => {
      if (child === process) stop(e);
    });
    process.on('exit', () => {
      if (child === process)
        stop(Error(diagnostic || 'Ad reader stopped; it will restart on the next check.'));
    });
    return process;
  }
  function read(file) {
    const task = tail.then(
      () =>
        new Promise((resolve, reject) => {
          if (closed) {
            reject(Error('Ad reader is closed.'));
            return;
          }
          const process = ensure(),
            id = ++sequence;
          const timer = setTimeout(() => {
            if (child === process)
              stop(Error('Ad reader timed out; it will restart on the next check.'));
          }, timeoutMs);
          timer.unref?.();
          pending = { id, resolve, reject, timer };
          process.stdin.write(JSON.stringify({ id, path: path.resolve(file) }) + '\n');
        }),
    );
    tail = task.catch(() => {});
    return task;
  }
  return {
    read,
    close() {
      closed = true;
      stop(Error('Ad reader is closed.'));
    },
  };
}
module.exports = { createAdScreenReader };
