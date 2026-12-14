const fs = require('node:fs'),
  path = require('node:path'),
  crypto = require('node:crypto'),
  tls = require('node:tls'),
  { execFile } = require('node:child_process');
const xml = (s) =>
  String(s).replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[c],
  );
const certificateOf = (pfx) =>
  new crypto.X509Certificate(
    tls.createSecureContext({ pfx, passphrase: '' }).context.getCertificate(),
  );
function profileFor(root) {
  const id = 'local.command-center.ca.' + root.fingerprint256.replace(/:/g, '').toLowerCase();
  const uuid = crypto
    .createHash('sha256')
    .update(root.raw)
    .digest('hex')
    .slice(0, 32)
    .replace(/(.{8})(.{4})(.{4})(.{4})(.{12})/, '$1-$2-$3-$4-$5');
  return `<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n<plist version="1.0"><dict><key>PayloadType</key><string>Configuration</string><key>PayloadVersion</key><integer>1</integer><key>PayloadIdentifier</key><string>${id}</string><key>PayloadUUID</key><string>${uuid}</string><key>PayloadDisplayName</key><string>Command Center Local Certificate</string><key>PayloadDescription</key><string>Installs the public local certificate authority for your Command Center computer. Enabling full trust permits TLS certificates signed by this authority. No device management, VPN, proxy, private key, or account is included. Remove this profile to remove its certificate.</string><key>PayloadRemovalDisallowed</key><false/><key>PayloadContent</key><array><dict><key>PayloadType</key><string>com.apple.security.root</string><key>PayloadVersion</key><integer>1</integer><key>PayloadIdentifier</key><string>${id}.root</string><key>PayloadUUID</key><string>${crypto
    .createHash('sha256')
    .update(id)
    .digest('hex')
    .slice(0, 32)
    .replace(
      /(.{8})(.{4})(.{4})(.{4})(.{12})/,
      '$1-$2-$3-$4-$5',
    )}</string><key>PayloadDisplayName</key><string>${xml(root.subject.replace(/^CN=/, ''))}</string><key>PayloadContent</key><data>${root.raw.toString('base64')}</data><key>PayloadCertificateFileName</key><string>Command-Center-Root.cer</string></dict></array></dict></plist>\n`;
}
async function localCertificates({ stateDir, crypt, ips, now = Date.now }) {
  const bundleFile = path.join(stateDir, 'remote-authority.dpapi');
  let bundle;
  if (fs.existsSync(bundleFile)) {
    try {
      bundle = JSON.parse(await crypt(fs.readFileSync(bundleFile, 'utf8'), true));
    } catch {
      throw Error(
        'Could not unlock the local phone certificate. The saved authority was left unchanged.',
      );
    }
  }
  let root, leaf, pfx;
  if (bundle) {
    try {
      root = new crypto.X509Certificate(Buffer.from(bundle.rootDer, 'base64'));
      if (
        !root.ca ||
        !root.verify(root.publicKey) ||
        Date.parse(root.validTo) < now() + 91 * 86400000
      )
        throw Error();
    } catch {
      throw Error(
        'The saved phone certificate authority needs attention. It was not replaced; remove its old phone profile before setting up a new authority.',
      );
    }
    try {
      pfx = Buffer.from(bundle.leafPfx, 'base64');
      leaf = certificateOf(pfx);
    } catch {
      leaf = null;
    }
  }
  if (
    !leaf ||
    !leaf.checkIssued(root) ||
    !leaf.verify(root.publicKey) ||
    Date.parse(leaf.validTo) < now() + 7 * 86400000 ||
    Date.parse(leaf.validFrom) > now() ||
    ips.some((ip) => !leaf.checkIP(ip))
  ) {
    const input = bundle?.rootPfx || '';
    const result = await new Promise((resolve, reject) => {
      const child = execFile(
        process.platform === 'win32' ? 'powershell.exe' : process.env.STELLA_PYTHON || 'python3',
        process.platform === 'win32'
          ? [
              '-NoProfile',
              '-NonInteractive',
              '-ExecutionPolicy',
              'Bypass',
              '-File',
              path.join(__dirname, 'create-local-authority.ps1'),
            ]
          : [path.join(__dirname, 'create-local-authority-linux.py')],
        { windowsHide: true, timeout: 30000, maxBuffer: 100000 },
        (e, out) => {
          if (e) {
            reject(Error('Could not prepare the local phone certificate.'));
            return;
          }
          try {
            resolve(JSON.parse(out));
          } catch {
            reject(Error('Could not read the generated phone certificate.'));
          }
        },
      );
      child.stdin.end(
        process.platform === 'win32' ? input : JSON.stringify({ rootPfx: input, ips }),
      );
    });
    const candidateRoot = new crypto.X509Certificate(Buffer.from(result.rootDer, 'base64')),
      candidatePfx = Buffer.from(result.leafPfx, 'base64'),
      candidateLeaf = certificateOf(candidatePfx);
    if (
      !candidateRoot.ca ||
      !candidateRoot.verify(candidateRoot.publicKey) ||
      !candidateLeaf.checkIssued(candidateRoot) ||
      !candidateLeaf.verify(candidateRoot.publicKey) ||
      (root && !candidateRoot.raw.equals(root.raw)) ||
      ips.some((ip) => !candidateLeaf.checkIP(ip))
    )
      throw Error('The generated phone certificate could not be verified.');
    fs.mkdirSync(stateDir, { recursive: true, mode: 0o700 });
    const encrypted = await crypt(JSON.stringify(result));
    if (!encrypted) throw Error('Windows could not protect the local phone certificate.');
    require('./storage.cjs').writePrivate(bundleFile, encrypted);
    bundle = result;
    root = candidateRoot;
    leaf = candidateLeaf;
    pfx = candidatePfx;
  }
  const profile = profileFor(root),
    publicDir = path.join(stateDir, 'phone-setup');
  fs.mkdirSync(publicDir, { recursive: true });
  fs.writeFileSync(path.join(publicDir, 'Command-Center-iPhone.mobileconfig'), profile);
  fs.writeFileSync(path.join(publicDir, 'Command-Center-Root.cer'), root.raw);
  return {
    options: { pfx, passphrase: '', minVersion: 'TLSv1.2' },
    profile,
    info: {
      fingerprint: leaf.fingerprint256,
      expiresAt: Date.parse(leaf.validTo),
      validityDays: (Date.parse(leaf.validTo) - Date.parse(leaf.validFrom)) / 86400000,
      authority: {
        name: root.subject.replace(/^CN=/, ''),
        fingerprint: root.fingerprint256,
        expiresAt: Date.parse(root.validTo),
      },
    },
  };
}
module.exports = { localCertificates, profileFor };
