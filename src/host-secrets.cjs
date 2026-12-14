const fs = require('node:fs'),
  path = require('node:path'),
  os = require('node:os'),
  crypto = require('node:crypto'),
  { execFile } = require('node:child_process');
function windowsProtect(input, decrypt = false) {
  return new Promise((resolve, reject) => {
    const script = decrypt
      ? '$ErrorActionPreference="Stop";Add-Type -AssemblyName System.Security;$b=[Convert]::FromBase64String([Console]::In.ReadToEnd());[Console]::Out.Write([Text.Encoding]::UTF8.GetString([Security.Cryptography.ProtectedData]::Unprotect($b,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser)))'
      : '$ErrorActionPreference="Stop";Add-Type -AssemblyName System.Security;$b=[Text.Encoding]::UTF8.GetBytes([Console]::In.ReadToEnd());[Console]::Out.Write([Convert]::ToBase64String([Security.Cryptography.ProtectedData]::Protect($b,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser)))';
    const child = execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', script],
      { windowsHide: true, timeout: 15000 },
      (err, out) =>
        err
          ? reject(Error('Windows could not access the saved Xbox credentials.'))
          : resolve(out.trim()),
    );
    child.stdin.end(input);
  });
}
function createProtection({
  platform = process.platform,
  keyFile = process.env.STELLA_SECRET_KEY_FILE ||
    path.join(os.homedir(), '.config', 'stella', 'host.key'),
} = {}) {
  return async function (input, decrypt = false) {
    if (platform === 'win32') return windowsProtect(input, decrypt);
    if (!fs.existsSync(keyFile)) {
      if (decrypt)
        throw Error(
          'This host has no credential key. Reauthorize accounts on the Pi; Windows credentials cannot be copied.',
        );
      fs.mkdirSync(path.dirname(keyFile), { recursive: true, mode: 0o700 });
      try {
        fs.writeFileSync(keyFile, crypto.randomBytes(32), { flag: 'wx', mode: 0o600 });
      } catch (e) {
        if (e.code !== 'EEXIST') throw e;
      }
    }
    const stat = fs.lstatSync(keyFile);
    if (
      !stat.isFile() ||
      stat.isSymbolicLink() ||
      (stat.mode & 0o077) !== 0 ||
      (typeof process.getuid === 'function' && stat.uid !== process.getuid())
    )
      throw Error('The host credential key must be an owner-only regular file (mode 0600).');
    const key = fs.readFileSync(keyFile);
    if (key.length !== 32) throw Error('Invalid host credential key.');
    if (decrypt) {
      if (!String(input).startsWith('stella:v1:'))
        throw Error('Credentials belong to a different platform. Reauthorize on this host.');
      const value = Buffer.from(input.slice(10), 'base64');
      if (value.length < 28) throw Error('Invalid protected credential.');
      const cipher = crypto.createDecipheriv('aes-256-gcm', key, value.subarray(0, 12));
      cipher.setAuthTag(value.subarray(12, 28));
      return Buffer.concat([cipher.update(value.subarray(28)), cipher.final()]).toString('utf8');
    }
    const iv = crypto.randomBytes(12),
      cipher = crypto.createCipheriv('aes-256-gcm', key, iv),
      data = Buffer.concat([cipher.update(String(input), 'utf8'), cipher.final()]);
    return 'stella:v1:' + Buffer.concat([iv, cipher.getAuthTag(), data]).toString('base64');
  };
}
module.exports = { protect: createProtection(), createProtection };
