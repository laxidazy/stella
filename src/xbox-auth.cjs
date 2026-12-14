const fs = require('node:fs'),
  path = require('node:path');
const { execFile } = require('node:child_process');
const { STATE } = require('./storage.cjs');
// Microsoft device-code / Xbox token exchange follows xal-node's MSAL adapter.
// See XBOX-NOTICES.txt for source attribution and the MIT license.
const CLIENT = process.env.STELLA_XBOX_CLIENT_ID;
const BASE = 'https://login.microsoftonline.com/consumers/oauth2/v2.0/';
const SCOPE = 'xboxlive.signin openid profile offline_access';
const { protect } = require('./host-secrets.cjs');
function createXboxAuth({
  file = path.join(STATE, 'xbox-credentials.dpapi'),
  fetcher = fetch,
  crypt = protect,
  now = Date.now,
} = {}) {
  let tokens,
    loaded = false,
    loading,
    refreshing,
    web,
    session,
    pollTimer,
    error = '',
    saving = Promise.resolve(),
    generation = 0;
  async function request(url, payload, form = false) {
    let response;
    try {
      response = await fetcher(url, {
        redirect: 'error',
        method: 'POST',
        headers: {
          'Content-Type': form ? 'application/x-www-form-urlencoded' : 'application/json',
        },
        body: form ? new URLSearchParams(payload).toString() : JSON.stringify(payload),
        signal: AbortSignal.timeout(20000),
      });
    } catch {
      throw Error('Could not reach Microsoft or Xbox. Check your internet connection.');
    }
    const body = await response.json();
    if (!response.ok) {
      const e = Error(
        'Microsoft/Xbox authorization failed (' +
          (body.error || body.XErr || response.status) +
          ').',
      );
      e.code = body.error;
      e.status = response.status;
      throw e;
    }
    return body;
  }
  async function load() {
    if (loaded) return;
    if (loading) return loading;
    loading = (async () => {
      if (fs.existsSync(file)) {
        const saved = JSON.parse(await crypt(fs.readFileSync(file, 'utf8'), true));
        tokens = saved.tokens || (saved.refresh_token ? saved : null);
        if (saved.session?.expiresAt > now()) {
          session = { ...saved.session, generation };
          const restored = session;
          pollTimer = setTimeout(() => poll(restored), Math.max(5, restored.interval) * 1000);
          pollTimer.unref();
        }
      }
      loaded = true;
    })().finally(() => (loading = null));
    return loading;
  }
  function save() {
    const value = tokens || session ? JSON.stringify({ tokens, session }) : null;
    const operation = saving.then(async () => {
      if (value === null) {
        fs.rmSync(file, { force: true });
        return;
      }
      const encrypted = await crypt(value);
      if (!encrypted) throw Error('Windows credential encryption failed.');
      require('./storage.cjs').writePrivate(file, encrypted);
    });
    saving = operation.catch(() => {});
    return operation;
  }
  function publicSession() {
    return session
      ? {
          userCode: session.user_code,
          verificationUri: session.verification_uri,
          expiresAt: session.expiresAt,
        }
      : null;
  }
  function status() {
    return { connected: !!tokens?.refresh_token, pending: publicSession(), error };
  }
  async function getStatus() {
    try {
      await load();
    } catch (e) {
      error = e.message;
    }
    return status();
  }
  async function install(body, expected) {
    if (expected !== generation) return false;
    tokens = {
      access_token: body.access_token,
      refresh_token: body.refresh_token || tokens?.refresh_token,
      expiresAt: now() + Number(body.expires_in) * 1000,
    };
    web = null;
    await save();
    return true;
  }
  async function poll(expected) {
    if (expected !== session || expected.generation !== generation) return;
    if (now() >= expected.expiresAt) {
      session = null;
      error = 'Microsoft sign-in expired. Click Connect Xbox to try again.';
      await save();
      return;
    }
    try {
      const body = await request(
        BASE + 'token',
        {
          grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
          client_id: CLIENT,
          device_code: expected.device_code,
        },
        true,
      );
      if (expected !== session) return;
      if (!body.access_token || !body.refresh_token)
        throw Error('Microsoft did not return Xbox credentials.');
      if (await install(body, expected.generation)) {
        session = null;
        error = '';
        await save();
      }
    } catch (e) {
      if (expected !== session) return;
      if (e.code === 'slow_down') expected.interval += 5;
      else if (e.code !== 'authorization_pending') {
        session = null;
        error =
          e.code === 'authorization_declined' || e.code === 'access_denied'
            ? 'Microsoft sign-in was declined.'
            : e.message;
        await save();
        return;
      }
    }
    if (expected === session) {
      pollTimer = setTimeout(() => poll(expected), expected.interval * 1000);
      pollTimer.unref();
    }
  }
  async function start() {
    if (!CLIENT) throw Error('Configure STELLA_XBOX_CLIENT_ID before pairing.');
    await load();
    if (session && now() < session.expiresAt) return status();
    clearTimeout(pollTimer);
    const expected = ++generation;
    const body = await request(BASE + 'devicecode', { client_id: CLIENT, scope: SCOPE }, true);
    if (expected !== generation) throw Error('Xbox sign-in was canceled.');
    const uri = new URL(body.verification_uri);
    if (
      uri.protocol !== 'https:' ||
      !['microsoft.com', 'www.microsoft.com', 'login.microsoftonline.com'].includes(uri.hostname)
    )
      throw Error('Microsoft returned an unexpected sign-in address.');
    if (!body.device_code || !body.user_code)
      throw Error('Microsoft did not provide a sign-in code.');
    session = {
      ...body,
      verification_uri: uri.href,
      generation: expected,
      interval: Math.max(5, Number(body.interval) || 5),
      expiresAt: now() + Number(body.expires_in) * 1000,
    };
    error = '';
    await save();
    if (expected !== generation || !session) return status();
    const started = session;
    pollTimer = setTimeout(() => poll(started), started.interval * 1000);
    pollTimer.unref();
    return status();
  }
  async function access() {
    await load();
    if (!tokens?.refresh_token) throw Error('Connect your Xbox account first.');
    if (tokens.expiresAt > now() + 60000) return tokens.access_token;
    if (!refreshing) {
      const expected = generation;
      refreshing = (async () => {
        const body = await request(
          BASE + 'token',
          {
            client_id: CLIENT,
            grant_type: 'refresh_token',
            refresh_token: tokens.refresh_token,
            scope: SCOPE,
          },
          true,
        );
        if (!body.access_token) throw Error('Reconnect your Xbox account.');
        if (!(await install(body, expected))) throw Error('Xbox connection changed. Please retry.');
        return tokens.access_token;
      })().finally(() => (refreshing = null));
    }
    return refreshing;
  }
  async function getWebToken(force = false) {
    if (force) web = null;
    if (web && web.expiresAt > now() + 60000) return web.header;
    const expected = generation;
    const token = await access();
    const user = await request('https://user.auth.xboxlive.com/user/authenticate', {
      Properties: {
        AuthMethod: 'RPS',
        RpsTicket: 'd=' + token,
        SiteName: 'user.auth.xboxlive.com',
      },
      RelyingParty: 'http://auth.xboxlive.com',
      TokenType: 'JWT',
    });
    const xsts = await request('https://xsts.auth.xboxlive.com/xsts/authorize', {
      Properties: { SandboxId: 'RETAIL', UserTokens: [user.Token] },
      RelyingParty: 'http://xboxlive.com',
      TokenType: 'JWT',
    });
    if (expected !== generation) throw Error('Xbox connection changed. Please retry.');
    const hash = xsts.DisplayClaims?.xui?.[0]?.uhs;
    if (!hash || !xsts.Token) throw Error('Xbox authorization was incomplete.');
    web = {
      header: 'XBL3.0 x=' + hash + ';' + xsts.Token,
      expiresAt: Date.parse(xsts.NotAfter) || now() + 600000,
    };
    return web.header;
  }
  return {
    status: getStatus,
    start,
    getWebToken,
    pendingActive: () => !!session,
    async cancelSignIn() {
      await load();
      ++generation;
      clearTimeout(pollTimer);
      session = null;
      error = '';
      await save();
      return status();
    },
    async disconnect() {
      await load();
      ++generation;
      clearTimeout(pollTimer);
      session = null;
      tokens = null;
      web = null;
      error = '';
      loaded = true;
      await save();
      return status();
    },
  };
}
module.exports = { createXboxAuth, protect };
