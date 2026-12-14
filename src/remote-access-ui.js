(() => {
  const el = (tag, text, cls) => {
    const e = document.createElement(tag);
    if (text !== undefined) e.textContent = text;
    if (cls) e.className = cls;
    return e;
  };
  const settings = document.querySelector('.settings > div');
  if (!settings) return;
  const panel = el('section', undefined, 'experience-group');
  panel.id = 'phone-access';
  panel.append(el('h3', 'Phone access'));
  settings.append(panel);
  if (location.protocol === 'https:') {
    panel.append(
      el(
        'p',
        'This device is paired. Account connections and paired-device management stay on the computer.',
      ),
    );
    for (const selector of ['#chat-connect', '#chat-out', '#chat-account']) {
      const control = document.querySelector(selector);
      if (control) control.disabled = true;
    }
    panel.append(
      el(
        'p',
        'Use your phone browser’s Add to Home Screen option for quick access. Keep Command Center running on the computer.',
        'settings-hint',
      ),
    );
    return;
  }
  const details = el('div'),
    notice = el('p');
  notice.setAttribute('role', 'status');
  notice.setAttribute('aria-live', 'polite');
  const actions = el('div', undefined, 'row'),
    pinBox = el('div', undefined, 'pairing-code');
  pinBox.hidden = true;
  const button = (text, fn) => {
    const b = el('button', text);
    b.type = 'button';
    b.onclick = async () => {
      b.disabled = true;
      try {
        await fn();
      } catch (e) {
        notice.textContent = e.message;
      } finally {
        b.disabled = false;
      }
    };
    return b;
  };
  async function request(body) {
    const r = await fetch(
        '/api/remote-access',
        body
          ? {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify(body),
            }
          : {},
      ),
      d = await r.json();
    if (!r.ok) throw Error(d.error || 'Phone access unavailable.');
    return d;
  }
  let expiry = 0;
  function render(data) {
    details.replaceChildren();
    details.append(
      el(
        'p',
        data.listening
          ? 'Connect your phone to the same home Wi-Fi, then open:'
          : data.error || 'Phone access is off.',
      ),
    );
    if (data.listening) {
      for (const url of data.urls) {
        const link = el('a', url);
        link.href = url;
        link.target = '_blank';
        link.rel = 'noopener';
        details.append(link, el('br'));
      }
    }
    if (data.certificate?.authority) {
      const ca = data.certificate.authority,
        save = el('a', 'Save iPhone certificate profile');
      save.href = '/api/remote-access/profile';
      save.download = 'Command-Center-iPhone.mobileconfig';
      details.append(save);
      details.append(
        el(
          'p',
          'If Safari cannot open the dashboard: save this file on the computer and send it to yourself. Open the attachment on your iPhone, then install it in Settings → Profile Downloaded. Next open Settings → General → About → Certificate Trust Settings and enable ' +
            ca.name +
            '.',
          'settings-hint',
        ),
      );
      details.append(
        el(
          'p',
          'Full trust allows TLS certificates signed by this computer’s local authority. The profile contains only its public certificate; it adds no device management, VPN or proxy. Remove it later in Settings → General → VPN & Device Management.',
          'settings-hint',
        ),
      );
      const fingerprint = el(
        'p',
        'Certificate: ' + ca.name + ' · SHA-256 ' + ca.fingerprint,
        'settings-hint',
      );
      fingerprint.style.overflowWrap = 'anywhere';
      details.append(fingerprint);
    }
    for (const device of data.devices) {
      const row = el('div', undefined, 'paired-device');
      row.append(
        el('span', device.name + ' · paired ' + new Date(device.createdAt).toLocaleDateString()),
        button('Remove', async () => render(await request({ operation: 'revoke', id: device.id }))),
      );
      details.append(row);
    }
    actions.replaceChildren();
    actions.append(
      button(data.enabled ? 'Turn off phone access' : 'Enable phone access', async () => {
        pinBox.hidden = true;
        render(await request({ operation: data.enabled ? 'disable' : 'enable' }));
      }),
    );
    if (data.listening)
      actions.append(
        button('Generate pairing code', async () => {
          const d = await request({ operation: 'pair' });
          expiry = d.expiresAt;
          pinBox.replaceChildren(
            el('strong', d.pin),
            el('p', 'Enter this code on your phone. It expires in five minutes and works once.'),
          );
          pinBox.hidden = false;
        }),
      );
    if (data.devices.length)
      actions.append(
        button('Remove all paired devices', async () =>
          render(await request({ operation: 'revoke', id: 'all' })),
        ),
      );
  }
  panel.append(
    details,
    actions,
    pinBox,
    notice,
    el(
      'p',
      'Only pair trusted devices. They can control devices, use connected accounts, and ask about saved assistant context. Check the certificate fingerprint on this host before trusting it. Turning off phone access removes all pairings.',
      'settings-hint',
    ),
  );
  request()
    .then(render)
    .catch((e) => (notice.textContent = e.message));
  setInterval(() => {
    if (expiry && Date.now() > expiry) {
      pinBox.hidden = true;
      expiry = 0;
    }
    if (panel.closest('details')?.open)
      request()
        .then(render)
        .catch(() => {});
  }, 15000);
})();
