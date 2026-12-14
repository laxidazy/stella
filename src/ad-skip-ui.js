(() => {
  const panel = document.createElement('section');
  panel.className = 'card';
  panel.style.marginBottom = '24px';
  panel.innerHTML =
    '<h2>YouTube ad skipping</h2><label style="margin-top:12px"><input id="auto-skip" type="checkbox" style="width:auto;margin-right:8px"> Skip starting ads and mid-video ads when available</label><p>Monitors both TVs throughout playback while a dashboard is open, checking about every 2 seconds when the previous check has finished. Presses a detected Skip button when an ad becomes skippable. Unskippable ads still play.</p><p id="skip-status" role="status" aria-live="polite">Checking auto-skip…</p>';
  document.querySelector('#cards').before(panel);
  const toggle = panel.querySelector('#auto-skip'),
    status = panel.querySelector('#skip-status');
  let saving = false;
  function render(data) {
    toggle.checked = Object.values(data.tvs).every((s) => s.enabled);
    toggle.indeterminate = data.enabled && !toggle.checked;
    status.textContent = data.enabled
      ? Object.entries(data.tvs)
          .map(([tv, s]) => `${tv === 'top' ? 'Top' : 'Bottom'} TV: ${s.message}`)
          .join(' · ')
      : 'Automatic ad skipping is off.';
  }
  async function refresh() {
    if (saving) return;
    try {
      const r = await fetch('/api/ad-skip');
      if (!r.ok) throw Error();
      render(await r.json());
    } catch {
      status.textContent = 'Auto-skip status unavailable.';
    }
  }
  toggle.onchange = async () => {
    saving = true;
    toggle.disabled = true;
    try {
      const r = await fetch('/api/ad-skip', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled: toggle.checked }),
      });
      if (!r.ok) throw Error();
      render(await r.json());
    } catch {
      status.textContent = 'Could not update auto-skip. Try refreshing.';
    } finally {
      saving = false;
      toggle.disabled = false;
    }
  };
  refresh();
  setInterval(refresh, 2000);
})();
