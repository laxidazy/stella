const https = require('node:https'),
  http = require('node:http'),
  os = require('node:os'),
  path = require('node:path');
const crypto = require('node:crypto');
const { STATE, load, write } = require('./storage.cjs'),
  { protect } = require('./xbox-auth.cjs');
const { localCertificates } = require('./local-certificates.cjs');
const privateAddress = (raw) => {
  const ip = String(raw || '').replace(/^::ffff:/, '');
  return (
    require('node:net').isIPv4(ip) && /^(127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(ip)
  );
};
const addresses = () => [
  ...new Set(
    Object.values(os.networkInterfaces())
      .flat()
      .filter((a) => a && !a.internal && a.family === 'IPv4' && privateAddress(a.address))
      .map((a) => a.address),
  ),
];
const digest = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');
const equal = (a, b) =>
  typeof a === 'string' &&
  typeof b === 'string' &&
  a.length === b.length &&
  crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));
const escape = (s) =>
  String(s).replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c],
  );
function pairingPage(message = '') {
  return `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Pair Command Center</title><style>body{margin:0;background:#080e19;color:#f3f6fc;font:16px system-ui}main{max-width:420px;margin:12vh auto;padding:24px}h1{font-size:28px}p{color:#b8c7dc;line-height:1.5}input,button{box-sizing:border-box;width:100%;padding:14px;margin-top:10px;border-radius:10px;border:1px solid #455b7a;background:#17263d;color:inherit;font:inherit}button{background:#316bc9;cursor:pointer}label{display:block;margin-top:18px}small{display:block;margin-top:20px;color:#b8c7dc}</style><main><h1>Command Center</h1><p>On your computer, open Settings & advanced controls → Phone access → Generate pairing code.</p><form method="post" action="/pair"><label for="pin">Six-digit pairing code</label><input id="pin" name="pin" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]{6}" maxlength="6" required><label for="name">Device name</label><input id="name" name="name" maxlength="60" placeholder="My phone"><button>Pair this device</button></form><p role="status">${escape(message)}</p><small>Use your home Wi-Fi. Only pair trusted devices. They can control devices and use your connected services and assistant context. Remove a device from the computer’s Phone access settings at any time.</small></main></html>`;
}
function createRemoteAccess({
  stateDir = STATE,
  port = 8766,
  upstreamPort = 8765,
  now = Date.now,
  ips = addresses,
  bind = process.env.STELLA_REMOTE_BIND || 'localhost',
  crypt = protect,
  certificate,
} = {}) {
  const file = path.join(stateDir, 'remote-access.json');
  const saved = load(file, { enabled: false, devices: [] });
  let devices = Array.isArray(saved.devices) ? saved.devices : [],
    enabled = saved.enabled === true,
    server = null,
    starting = null,
    pin = null,
    error = null,
    certificateInfo = null,
    phoneProfile = null;
  const attempts = new Map();
  const diagnostics = {
    requests: 0,
    lastRequestAt: 0,
    tlsErrors: 0,
    lastTlsError: null,
    lastTlsAt: 0,
  };
  function persist() {
    write(file, { enabled, devices });
  }
  function prune() {
    devices = devices.filter((d) => d.expiresAt > now());
    for (const [ip, value] of attempts) if (now() - value.at > 600000) attempts.delete(ip);
  }
  function status() {
    prune();
    return {
      enabled,
      listening: !!server?.listening,
      port,
      urls: server?.listening && bind !== 'localhost' ? ['https://' + bind + ':' + port] : [],
      devices: devices.map(({ id, name, createdAt, expiresAt }) => ({
        id,
        name,
        createdAt,
        expiresAt,
      })),
      error,
      certificate: certificateInfo,
      diagnostics: { ...diagnostics },
    };
  }
  function newPin() {
    if (!server?.listening) throw Error('Enable phone access first.');
    const code = String(crypto.randomInt(100000, 1000000));
    pin = { hash: digest(code), expiresAt: now() + 300000 };
    return { pin: code, expiresAt: pin.expiresAt };
  }
  function revoke(id) {
    devices = id === 'all' ? [] : devices.filter((d) => d.id !== id);
    persist();
  }
  async function tls() {
    if (certificate) return certificate;
    const material = await localCertificates({ stateDir, crypt, ips: [bind], now });
    certificateInfo = material.info;
    phoneProfile = material.profile;
    return material.options;
  }
  async function body(req) {
    let size = 0,
      parts = [];
    for await (const part of req) {
      size += part.length;
      if (size > 32768) throw Error('Request too large');
      parts.push(part);
    }
    return Buffer.concat(parts);
  }
  async function handle(req, res) {
    // Native form POSTs send Origin: null under no-referrer. Keep same-origin
    // submissions identifiable while withholding referrers from other sites.
    const headers = {
      'Cache-Control': 'no-store',
      'Referrer-Policy': 'same-origin',
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'DENY',
      'Content-Security-Policy': "frame-ancestors 'none'; base-uri 'self'",
    };
    const json = (code, data) => {
      res.writeHead(code, { ...headers, 'Content-Type': 'application/json' });
      res.end(JSON.stringify(data));
    };
    const html = (code, message) => {
      res.writeHead(code, { ...headers, 'Content-Type': 'text/html; charset=utf-8' });
      res.end(pairingPage(message));
    };
    try {
      diagnostics.requests++;
      diagnostics.lastRequestAt = now();
      if (!enabled || !privateAddress(req.socket.remoteAddress)) {
        json(403, { error: 'Home-network access only' });
        return;
      }
      const hosts = new Set([bind + ':' + port]);
      if (!hosts.has(req.headers.host)) {
        json(403, { error: 'Invalid host' });
        return;
      }
      const origin = 'https://' + req.headers.host;
      if (!['GET', 'HEAD'].includes(req.method) && req.headers.origin !== origin) {
        json(403, { error: 'Invalid origin' });
        return;
      }
      const url = new URL(req.url, origin);
      if (
        url.origin !== origin ||
        !req.url.startsWith('/') ||
        req.url.startsWith('//') ||
        url.pathname.startsWith('//')
      ) {
        json(403, { error: 'Invalid address' });
        return;
      }
      prune();
      const cookie = /(?:^|;\s*)__Host-cc-device=([A-Za-z0-9_-]{43})(?:;|$)/.exec(
        req.headers.cookie || '',
      )?.[1];
      const device = cookie && devices.find((d) => equal(d.hash, digest(cookie)));
      if (url.pathname === '/pair' && req.method === 'POST') {
        const ip = req.socket.remoteAddress,
          record = attempts.get(ip) || { at: now(), count: 0 };
        record.count++;
        attempts.set(ip, record);
        if (record.count > 5) {
          html(429, 'Too many attempts. Wait ten minutes before trying again.');
          return;
        }
        const input = new URLSearchParams((await body(req)).toString()),
          code = input.get('pin') || '';
        if (
          !pin ||
          pin.expiresAt <= now() ||
          !/^\d{6}$/.test(code) ||
          !equal(pin.hash, digest(code))
        ) {
          html(401, 'That code is incorrect or expired. Generate another code on the computer.');
          return;
        }
        const token = crypto.randomBytes(32).toString('base64url'),
          expiresAt = now() + 30 * 86400000;
        pin = null;
        attempts.delete(ip);
        devices = devices.slice(-19);
        devices.push({
          id: crypto.randomUUID(),
          hash: digest(token),
          name:
            String(input.get('name') || 'Paired device')
              .trim()
              .slice(0, 60) || 'Paired device',
          createdAt: now(),
          expiresAt,
        });
        persist();
        res.writeHead(303, {
          ...headers,
          Location: '/',
          'Set-Cookie': `__Host-cc-device=${token}; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=${30 * 86400}`,
        });
        res.end();
        return;
      }
      if (!device) {
        if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/pair'))
          html(200, '');
        else json(401, { error: 'Pair this device from the computer’s Phone access settings.' });
        return;
      }
      if (url.pathname === '/api/remote-access' || url.pathname.startsWith('/api/remote-access/')) {
        json(403, { error: 'Manage phone access on the computer.' });
        return;
      }
      if (
        url.pathname.startsWith('/api/stella/diagnostics') ||
        url.pathname === '/api/stella/live/memory' ||
        url.pathname === '/api/stella/memory'
      ) {
        json(403, { error: 'Review history and manage memory on the host.' });
        return;
      }
      if (url.pathname === '/api/music/config') {
        json(403, { error: 'Configure the music connection on the host computer.' });
        return;
      }
      if (url.pathname === '/api/stella/live/config') {
        json(403, { error: 'Configure Gemini credentials on the host computer.' });
        return;
      }
      if (
        url.pathname.startsWith('/auth/') ||
        (url.pathname.startsWith('/api/auth/') &&
          !['/api/auth/status', '/api/auth/models', '/api/auth/test'].includes(url.pathname)) ||
        [
          '/api/xbox/connect',
          '/api/xbox/disconnect',
          '/api/xbox/cancel-signin',
          '/api/xbox/select',
        ].includes(url.pathname)
      ) {
        json(403, { error: 'Manage account connections on the computer.' });
        return;
      }
      if (!['GET', 'HEAD', 'POST'].includes(req.method)) {
        json(405, { error: 'Unsupported method' });
        return;
      }
      const payload = await body(req);
      const proxy = http.request(
        {
          host: 'localhost',
          port: upstreamPort,
          path: url.pathname + url.search,
          method: req.method,
          headers: {
            Host: 'localhost:' + upstreamPort,
            Origin: 'http://localhost:' + upstreamPort,
            'Content-Type': req.headers['content-type'] || 'application/json',
            'Content-Length': payload.length,
          },
        },
        (upstream) => {
          const out = { ...upstream.headers, ...headers };
          delete out['set-cookie'];
          res.writeHead(upstream.statusCode, out);
          upstream.pipe(res);
        },
      );
      proxy.setTimeout(240000, () => proxy.destroy(Error('timeout')));
      proxy.on('error', () => {
        if (res.destroyed) return;
        if (!res.headersSent)
          json(502, { error: 'Command Center is unavailable on the computer.' });
        else res.destroy();
      });
      req.on('aborted', () => proxy.destroy());
      res.once('close', () => {
        if (!res.writableEnded) proxy.destroy();
      });
      proxy.end(payload);
    } catch {
      if (!res.headersSent) json(400, { error: 'Could not process that request.' });
      else res.destroy();
    }
  }
  async function start() {
    if (!enabled) return status();
    if (server?.listening) return status();
    if (starting) return starting;
    starting = (async () => {
      try {
        if (!privateAddress(bind) || !ips().includes(bind)) {
          throw Error(
            'Set STELLA_REMOTE_BIND to a private network address assigned to this host and restart before enabling phone access.',
          );
        }
        const options = await tls();
        if (!enabled) return status();
        server = https.createServer(options, handle);
        server.on('tlsClientError', (e) => {
          diagnostics.tlsErrors++;
          diagnostics.lastTlsAt = now();
          diagnostics.lastTlsError = /^[A-Z0-9_]+$/.test(e.code || '')
            ? e.code
            : 'TLS_CONNECTION_FAILED';
        });
        server.requestTimeout = 250000;
        server.headersTimeout = 15000;
        await new Promise((resolve, reject) => {
          server.once('error', reject);
          server.listen(port, bind, resolve);
        });
        server.on('error', () => {
          error = 'Phone access could not keep listening.';
        });
        error = null;
        persist();
        return status();
      } catch (e) {
        error = e.code === 'EADDRINUSE' ? 'Phone access port is already in use.' : e.message;
        return status();
      } finally {
        starting = null;
      }
    })();
    return starting;
  }
  function close() {
    pin = null;
    if (server) {
      server.closeAllConnections?.();
      server.close();
      server = null;
    }
  }
  return {
    status,
    newPin,
    revoke,
    start,
    close,
    profile() {
      if (!phoneProfile) throw Error('Enable phone access before saving the certificate profile.');
      return phoneProfile;
    },
    async enable() {
      if (!privateAddress(bind) || !ips().includes(bind))
        throw Error(
          'Configure STELLA_REMOTE_BIND with a private address assigned to this host before enabling phone access.',
        );
      enabled = true;
      persist();
      return start();
    },
    async disable() {
      enabled = false;
      devices = [];
      close();
      persist();
      return status();
    },
  };
}
module.exports = { createRemoteAccess, privateAddress, pairingPage };
