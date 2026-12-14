const { execFile } = require('node:child_process'),
  path = require('node:path');
async function readScreen(file, { platform = process.platform, exec = execFile } = {}) {
  const windows = platform === 'win32',
    program = windows ? 'powershell.exe' : process.env.STELLA_PYTHON || 'python3';
  const args = windows
    ? [
        '-NoProfile',
        '-NonInteractive',
        '-ExecutionPolicy',
        'Bypass',
        '-File',
        path.join(__dirname, 'read-tv-screen.ps1'),
        '-ImagePath',
        file,
      ]
    : [path.join(__dirname, 'read-screen-linux.py'), file];
  const output = await new Promise((resolve, reject) =>
    exec(program, args, { windowsHide: true, timeout: 30000, maxBuffer: 1000000 }, (e, out) =>
      e
        ? reject(Error('Could not read the TV screen. Check the host OCR installation.'))
        : resolve(out),
    ),
  );
  const screen = JSON.parse(Buffer.from(output.trim(), 'base64').toString('utf8'));
  if (
    !Array.isArray(screen.lines) ||
    !Number.isFinite(screen.width) ||
    !Number.isFinite(screen.height)
  )
    throw Error('Invalid screen reader response.');
  return screen;
}
module.exports = { readScreen };
