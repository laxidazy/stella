(() => {
  const panel = document.createElement('section');
  panel.className = 'card';
  panel.style.marginBottom = '24px';
  panel.innerHTML = `<h2>Connect your ChatGPT plan</h2><p>Authorize Command Center and Stella to answer questions and interpret flexible commands using your ChatGPT plan. This is an independent local app. Usage counts toward your plan’s limits.</p><div class="row"><select id="chat-account" aria-label="ChatGPT account" style="padding:12px;border-radius:10px;background:#0e1623;color:white"><option value="">Add a ChatGPT account</option></select><button id="chat-connect">Continue with ChatGPT</button><button id="chat-out" hidden>Sign out</button></div><div class="row"><select id="chat-model" aria-label="ChatGPT model" hidden style="padding:12px;border-radius:10px;background:#0e1623;color:white"></select><button id="chat-test" hidden>Test connection</button></div><p id="chat-status" role="status" aria-live="polite">Checking account connection…</p><p style="font-size:13px">Signing in opens your normal browser. Simple commands run locally. Stella questions, recent conversation context, and flexible commands use the selected model when Use ChatGPT is enabled in the voice panel. <a href="https://chatgpt.com/settings/usage" target="_blank" rel="noopener" style="color:#91c9ff">Manage ChatGPT usage and app access</a></p>`;
  document.querySelector('header').after(panel);
  const account = panel.querySelector('#chat-account'),
    model = panel.querySelector('#chat-model'),
    message = panel.querySelector('#chat-status'),
    connect = panel.querySelector('#chat-connect'),
    out = panel.querySelector('#chat-out'),
    test = panel.querySelector('#chat-test');
  let previous = '',
    catalogLoaded = false,
    working = false;
  async function post(route, body = {}) {
    const r = await fetch('/api/auth/' + route, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const d = await r.json();
    if (!r.ok) throw Error(d.error || 'Account request failed.');
    return d;
  }
  async function refresh() {
    if (working) return;
    try {
      const r = await fetch('/api/auth/status');
      const d = await r.json();
      if (!r.ok) throw Error(d.error);
      const signature = JSON.stringify([d.accounts, d.active, d.connected]);
      if (previous !== signature) {
        previous = signature;
        account.replaceChildren();
        for (const a of d.accounts) {
          const option = new Option(a.label, a.id);
          account.add(option);
        }
        account.add(new Option('Add a ChatGPT account', ''));
        account.value = d.active || '';
        out.hidden = !d.connected;
        catalogLoaded = false;
      }
      message.textContent = d.message;
      if (d.connected && !catalogLoaded) {
        catalogLoaded = true;
        const m = await post('models');
        model.replaceChildren(...m.models.map((x) => new Option(x.name, x.id)));
        model.hidden = false;
        test.hidden = false;
        window.dispatchEvent(new Event('cc:modelchange'));
        test.disabled = !m.models.length;
        if (!m.models.length)
          message.textContent = 'Signed in, but no models are available to this account.';
      }
      if (!d.connected) {
        model.hidden = true;
        test.hidden = true;
      }
    } catch (e) {
      message.textContent = e.message;
    }
  }
  async function action(fn) {
    if (working) return;
    working = true;
    connect.disabled = true;
    test.disabled = true;
    out.disabled = true;
    try {
      await fn();
    } catch (e) {
      message.textContent = e.message;
    } finally {
      working = false;
      connect.disabled = false;
      test.disabled = !model.options.length;
      out.disabled = false;
    }
  }
  connect.onclick = () =>
    action(async () => {
      await post('start', { accountId: account.value || undefined });
      message.textContent = 'Complete sign-in and authorization in your browser, then return here.';
    });
  out.onclick = () =>
    action(async () => {
      const d = await post('signout');
      message.textContent = d.message;
      catalogLoaded = false;
      previous = '';
    });
  account.onchange = () => {
    if (account.value)
      action(async () => {
        await post('select', { accountId: account.value });
        catalogLoaded = false;
        previous = '';
      });
  };
  test.onclick = () =>
    action(async () => {
      message.textContent = 'Testing ChatGPT plan access…';
      const d = await post('test', { model: model.value });
      message.textContent = d.message + ' ' + d.reply;
    });
  window.CCAuth = { ready: refresh() };
  setInterval(refresh, 5000);
})();
