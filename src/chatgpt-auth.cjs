const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFile } = require('node:child_process');
const AUTH = 'https://auth.openai.com';
const RESOURCE = 'https://api.openai.com/v1';
const REDIRECT = 'http://localhost:8765/auth/callback';
const stateDir = require('./storage.cjs').STATE;
const random = () => crypto.randomBytes(32).toString('base64url');
const sha = (s) => crypto.createHash('sha256').update(s).digest('base64url');
function ps(script, input = '') {
  return new Promise((resolve, reject) => {
    const child = execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', script],
      { windowsHide: true, timeout: 15000, maxBuffer: 1024 * 1024 },
      (error, out) =>
        error
          ? reject(Error('Windows credential protection or browser launch failed.'))
          : resolve(out.trim()),
    );
    child.stdin.end(input);
  });
}
async function fetchJson(url, options = {}) {
  const r = await fetch(url, { ...options, redirect: 'error', signal: AbortSignal.timeout(20000) });
  if (!r.ok)
    throw Error(
      `OpenAI request failed (HTTP ${r.status}). Try signing in again or check your account access.`,
    );
  return r.json();
}
async function validateIdentity(token, clientId, nonce, discovery, fetcher = fetchJson) {
  if (typeof token !== 'string') throw Error('Sign-in did not return an identity token.');
  const parts = token.split('.');
  if (parts.length !== 3) throw Error('Invalid identity token.');
  const header = JSON.parse(Buffer.from(parts[0], 'base64url'));
  const claims = JSON.parse(Buffer.from(parts[1], 'base64url'));
  if (!['RS256', 'ES256'].includes(header.alg) || typeof header.kid !== 'string')
    throw Error('Unsupported identity signature.');
  const jwks = await fetcher(discovery.jwks_uri);
  const key = jwks.keys.find(
    (k) => k.kid === header.kid && (!k.use || k.use === 'sig') && (!k.alg || k.alg === header.alg),
  );
  if (!key) throw Error('Identity signing key not found.');
  const publicKey = crypto.createPublicKey({ key, format: 'jwk' });
  const options =
    header.alg === 'ES256' ? { key: publicKey, dsaEncoding: 'ieee-p1363' } : publicKey;
  if (
    !crypto.verify(
      'sha256',
      Buffer.from(parts[0] + '.' + parts[1]),
      options,
      Buffer.from(parts[2], 'base64url'),
    )
  )
    throw Error('Identity signature did not verify.');
  const now = Date.now() / 1000;
  if (
    claims.iss !== AUTH ||
    claims.iss !== discovery.issuer ||
    !(Array.isArray(claims.aud) ? claims.aud.includes(clientId) : claims.aud === clientId) ||
    typeof claims.exp !== 'number' ||
    claims.exp < now - 5 ||
    typeof claims.iat !== 'number' ||
    claims.iat > now + 5 ||
    (claims.nbf && claims.nbf > now + 5) ||
    claims.nonce !== nonce ||
    typeof claims.sub !== 'string' ||
    !claims.sub
  )
    throw Error('Identity claims did not verify.');
  if (Array.isArray(claims.aud) && claims.aud.length > 1 && claims.azp !== clientId)
    throw Error('Identity authorized party did not verify.');
  return claims;
}
function createAuth() {
  fs.mkdirSync(stateDir, { recursive: true, mode: 0o700 });
  const hostFile = path.join(stateDir, 'host.json');
  if (!fs.existsSync(hostFile))
    fs.writeFileSync(hostFile, JSON.stringify({ host: 'urn:uuid:' + crypto.randomUUID() }), {
      flag: 'wx',
      mode: 0o600,
    });
  const host = JSON.parse(fs.readFileSync(hostFile)).host;
  const vault = path.join(stateDir, 'accounts.dpapi');
  let data = { accounts: [], active: null },
    loaded = false,
    loadPromise = null,
    refreshPromise = null;
  let lastMessage = 'Not connected to ChatGPT.';
  const tickets = new Map(),
    pending = new Map();
  let modelCatalog = null;
  async function load() {
    if (loaded) return;
    if (loadPromise) return loadPromise;
    loadPromise = (async () => {
      if (fs.existsSync(vault)) {
        const decoded = await require('./host-secrets.cjs').protect(
          fs.readFileSync(vault, 'utf8'),
          true,
        );
        data = JSON.parse(decoded);
        if (data.accounts.some((a) => a.client_id === data.active && a.access_token))
          lastMessage = 'Saved ChatGPT connection restored.';
      }
      loaded = true;
    })();
    return loadPromise;
  }
  async function save() {
    const encrypted = await require('./host-secrets.cjs').protect(JSON.stringify(data));
    if (!encrypted)
      throw Error('Windows did not protect the account credentials. Please reconnect ChatGPT.');
    require('./storage.cjs').writePrivate(vault, encrypted);
  }
  const current = () => data.accounts.find((a) => a.client_id === data.active);
  const connected = (a) => !!(a?.access_token && a.scopes?.includes('chatgpt.tokens.use.direct'));
  async function status() {
    await load();
    return {
      connected: connected(current()),
      active: data.active,
      accounts: data.accounts.map((a) => ({
        id: a.client_id,
        label: `${a.email || 'ChatGPT account'} · ${a.client_id.slice(-6)}`,
      })),
      message: lastMessage,
    };
  }
  async function discovery() {
    const d = await fetchJson(AUTH + '/.well-known/openid-configuration');
    if (d.issuer !== AUTH || !d.jwks_uri?.startsWith(AUTH + '/'))
      throw Error('Unexpected OpenAI identity configuration.');
    return d;
  }
  async function start(accountId) {
    await load();
    if (accountId && !data.accounts.some((a) => a.client_id === accountId))
      throw Error('Unknown saved ChatGPT account.');
    const ticket = random();
    tickets.set(ticket, { accountId, expires: Date.now() + 60000 });
    if (process.platform === 'win32')
      await ps(
        'Start-Process ([Console]::In.ReadToEnd())',
        'http://localhost:8765/auth/open?ticket=' + ticket,
      );
    else
      await new Promise((resolve, reject) =>
        execFile(
          'xdg-open',
          ['http://localhost:8765/auth/open?ticket=' + ticket],
          { timeout: 10000 },
          (e) =>
            e
              ? reject(Error('Open the dashboard in a browser on the Pi desktop to sign in.'))
              : resolve(),
        ),
      );
    lastMessage = 'Complete ChatGPT authorization in your browser.';
    return { ok: true };
  }
  async function open(url, res) {
    await load();
    const ticket = url.searchParams.get('ticket');
    const entry = tickets.get(ticket);
    tickets.delete(ticket);
    if (!entry || entry.expires < Date.now())
      throw Error('Sign-in link expired. Click Continue with ChatGPT again.');
    const account = data.accounts.find((a) => a.client_id === entry.accountId);
    const state = random(),
      cookie = random(),
      verifier = random(),
      nonce = random();
    pending.set(state, {
      cookie: sha(cookie),
      verifier,
      nonce,
      account,
      expires: Date.now() + 600000,
    });
    const u = new URL(AUTH + '/api/accounts/authorize');
    u.search = new URLSearchParams({
      client_id: account?.client_id || 'dynamic_agent_client',
      ext_agent_host_id: host,
      response_type: 'code',
      redirect_uri: REDIRECT,
      scope: 'openid profile email offline_access resource.invoke chatgpt.tokens.use.direct',
      resource: RESOURCE,
      state,
      nonce,
      code_challenge_method: 'S256',
      code_challenge: sha(verifier),
    }).toString();
    if (!account) u.searchParams.set('agent_name_hint', 'TV Command Center');
    res.writeHead(302, {
      Location: u.toString(),
      'Set-Cookie': `cc-auth=${cookie}; HttpOnly; SameSite=Lax; Path=/auth; Max-Age=600`,
      'Cache-Control': 'no-store',
      'Referrer-Policy': 'no-referrer',
    });
    res.end();
  }
  async function callback(url, req) {
    await load();
    const state = url.searchParams.get('state'),
      tx = pending.get(state);
    pending.delete(state);
    const cookie = (req.headers.cookie || '')
      .split(';')
      .map((x) => x.trim())
      .find((x) => x.startsWith('cc-auth='))
      ?.slice(8);
    if (!tx || tx.expires < Date.now() || !cookie || sha(cookie) !== tx.cookie)
      throw Error('Sign-in could not be verified. Click Continue with ChatGPT to try again.');
    if (url.searchParams.has('error'))
      throw Error('ChatGPT authorization was declined or unavailable. No account was connected.');
    const clientId = url.searchParams.get('client_id') || tx.account?.client_id;
    if (
      !clientId ||
      clientId === 'dynamic_agent_client' ||
      (tx.account && clientId !== tx.account.client_id)
    )
      throw Error('ChatGPT registration was incomplete.');
    const code = url.searchParams.get('code');
    if (!code) throw Error('Sign-in did not return an authorization code.');
    const tokens = await fetchJson(AUTH + '/api/accounts/oauth/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        client_id: clientId,
        code,
        code_verifier: tx.verifier,
        redirect_uri: REDIRECT,
        resource: RESOURCE,
      }),
    });
    const claims = await validateIdentity(tokens.id_token, clientId, tx.nonce, await discovery());
    if (tx.account && tx.account.subject !== claims.sub)
      throw Error('Sign-in account does not match the saved account.');
    const scopes = (tokens.scope || '').split(/\s+/);
    if (!scopes.includes('chatgpt.tokens.use.direct') || !tokens.access_token)
      throw Error(
        'ChatGPT plan usage was not authorized. Enable it in ChatGPT Settings → Usage, then sign in again.',
      );
    const account = {
      client_id: clientId,
      subject: claims.sub,
      email: claims.email || '',
      id_token: tokens.id_token,
      access_token: tokens.access_token,
      refresh_token: tokens.refresh_token,
      scopes,
      expires: Date.now() + Number(tokens.expires_in || 3600) * 1000,
    };
    const previous = data;
    data = {
      accounts: [...data.accounts.filter((a) => a.client_id !== clientId), account],
      active: clientId,
    };
    try {
      await save();
    } catch (e) {
      data = previous;
      throw e;
    }
    lastMessage = 'ChatGPT connected. Choose an available model and test the connection.';
  }
  async function access() {
    await load();
    const a = current();
    if (!connected(a)) throw Error('Continue with ChatGPT first.');
    if (a.expires > Date.now() + 60000) return a.access_token;
    if (!a.refresh_token) throw Error('Please sign in again to renew ChatGPT access.');
    if (!refreshPromise)
      refreshPromise = (async () => {
        const t = await fetchJson(AUTH + '/api/accounts/oauth/token', {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({
            grant_type: 'refresh_token',
            client_id: a.client_id,
            refresh_token: a.refresh_token,
            resource: RESOURCE,
          }),
        });
        if (!t.access_token || !t.refresh_token)
          throw Error('Could not renew ChatGPT access. Sign in again.');
        Object.assign(a, {
          access_token: t.access_token,
          refresh_token: t.refresh_token,
          expires: Date.now() + Number(t.expires_in || 3600) * 1000,
          scopes: t.scope ? t.scope.split(/\s+/) : a.scopes,
        });
        if (t.id_token) a.id_token = t.id_token;
        await save();
      })().finally(() => {
        refreshPromise = null;
      });
    await refreshPromise;
    return current().access_token;
  }
  async function models() {
    const token = await access(),
      account = current().client_id;
    const result = await fetchJson(RESOURCE + '/models', {
      headers: { Authorization: 'Bearer ' + token },
    });
    const value = {
      models: (result.models || [])
        .filter((m) => m.visibility === 'list')
        .map((m) => ({ id: m.slug, name: m.display_name || m.slug })),
    };
    modelCatalog = { account, at: Date.now(), value };
    return value;
  }
  async function respond(
    model,
    instructions,
    input,
    { webSearch = false, signal, onTextDelta } = {},
  ) {
    if (typeof model !== 'string' || !model.trim())
      throw Error(
        'This request arrived without a ChatGPT model attached. Refresh Command Center or reselect a model, then retry.',
      );
    await load();
    const catalog =
      modelCatalog &&
      modelCatalog.account === current()?.client_id &&
      Date.now() - modelCatalog.at < 60000
        ? modelCatalog.value
        : await models();
    if (!catalog.models.some((m) => m.id === model))
      throw Error('Select an available ChatGPT model in the account panel.');
    signal?.throwIfAborted();
    const timeout = AbortSignal.timeout(webSearch ? 120000 : 60000);
    const r = await fetch(RESOURCE + '/responses', {
      redirect: 'error',
      method: 'POST',
      headers: { Authorization: 'Bearer ' + (await access()), 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model,
        store: false,
        stream: true,
        instructions,
        input: Array.isArray(input) ? input : [{ role: 'user', content: input }],
        ...(webSearch
          ? {
              tools: [{ type: 'web_search' }],
              tool_choice: 'required',
              include: ['web_search_call.action.sources'],
            }
          : {}),
      }),
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });
    if (!r.ok)
      throw Error(
        webSearch
          ? `Live search is unavailable with this account or selected model (HTTP ${r.status}). Try another available model or check your usage limits.`
          : `ChatGPT request failed (HTTP ${r.status}). Check your account permissions and usage limits.`,
      );
    const result = await require('./response-stream.cjs').readResponseStream(r.body, {
      onEvent: (event) => {
        signal?.throwIfAborted();
        if (event.type === 'response.output_text.delta' && typeof event.delta === 'string')
          onTextDelta?.(event.delta);
      },
    });
    signal?.throwIfAborted();
    return result;
  }
  async function infer(model, instructions, input, options) {
    return (await respond(model, instructions, input, options)).text;
  }
  async function test(model) {
    const catalog = await models();
    if (!catalog.models.some((m) => m.id === model))
      throw Error('Select a model available to this ChatGPT account.');
    const r = await fetch(RESOURCE + '/responses', {
      redirect: 'error',
      method: 'POST',
      headers: { Authorization: 'Bearer ' + (await access()), 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model,
        store: false,
        stream: true,
        input: [{ role: 'user', content: 'Reply with exactly: Command Center connected.' }],
      }),
      signal: AbortSignal.timeout(45000),
    });
    if (!r.ok)
      throw Error(
        `ChatGPT connection test failed (HTTP ${r.status}). Check app access and usage limits in ChatGPT Settings.`,
      );
    let buffer = '',
      complete = false,
      output = '';
    const decoder = new TextDecoder();
    for await (const chunk of r.body) {
      buffer += decoder.decode(chunk, { stream: true });
      let index;
      while ((index = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, index).trim();
        buffer = buffer.slice(index + 1);
        if (!line.startsWith('data:')) continue;
        const payload = line.slice(5).trim();
        if (payload === '[DONE]') continue;
        const event = JSON.parse(payload);
        if (event.type === 'response.output_text.delta') output += event.delta || '';
        if (event.type === 'response.completed') complete = true;
        if (['response.failed', 'response.incomplete', 'error'].includes(event.type))
          throw Error(
            'ChatGPT did not complete the test. Check your plan usage and app permissions.',
          );
      }
    }
    if (!complete) throw Error('ChatGPT connection ended before completion.');
    lastMessage = 'Connection test passed using your ChatGPT plan.';
    return { ok: true, message: lastMessage, reply: output.slice(0, 500) };
  }
  async function select(id) {
    await load();
    if (!data.accounts.some((a) => a.client_id === id)) throw Error('Unknown account');
    data.active = id;
    await save();
    return status();
  }
  async function signOut() {
    await load();
    const a = current();
    let revoked = true;
    if (a?.refresh_token) {
      try {
        const d = await discovery();
        if (!d.revocation_endpoint?.startsWith(AUTH + '/')) throw Error('Invalid endpoint');
        const r = await fetch(d.revocation_endpoint, {
          redirect: 'error',
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({
            token: a.refresh_token,
            token_type_hint: 'refresh_token',
            client_id: a.client_id,
          }),
          signal: AbortSignal.timeout(15000),
        });
        revoked = r.ok;
      } catch {
        revoked = false;
      }
    }
    if (a)
      for (const k of ['access_token', 'refresh_token', 'id_token', 'scopes', 'expires'])
        delete a[k];
    await save();
    lastMessage = revoked
      ? 'Signed out of ChatGPT.'
      : 'Signed out locally. Remote revocation was not confirmed; disconnect this app in ChatGPT Settings.';
    return { ok: true, message: lastMessage };
  }
  function pendingActive() {
    for (const [key, tx] of pending) if (tx.expires < Date.now()) pending.delete(key);
    return pending.size > 0;
  }
  return {
    status,
    start,
    open,
    callback,
    models,
    test,
    infer,
    respond,
    select,
    signOut,
    pendingActive,
    setError(message) {
      lastMessage = message;
    },
  };
}
module.exports = { createAuth, validateIdentity };
