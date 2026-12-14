(() => {
  document.addEventListener('DOMContentLoaded', async () => {
    try {
      const response = await fetch('/api/runtime');
      if (!response.ok) return;
      const runtime = await response.json();
      if (!runtime.isPi) return;
      const line = document.createElement('p');
      line.id = 'stella-pi-host';
      line.className = 'settings-hint';
      const host = document.createElement('strong');
      host.textContent = 'Running on Stella Pi';
      line.append(host, document.createTextNode(' · This dashboard is a remote control. '));
      if (['localhost'].includes(location.hostname)) {
        const voice = document.createElement('a');
        voice.href = 'http://localhost:8768/';
        voice.target = '_blank';
        voice.rel = 'noopener';
        voice.textContent = 'Type and hear Stella through the Pi speakers';
        line.append(voice);
      }
      document.querySelector('main > header').append(line);
      const footer = document.querySelector('footer');
      if (footer)
        footer.textContent =
          'Stella runs on the Raspberry Pi. Closing this dashboard or turning off your PC does not stop the controller, music player, or ad monitoring.';
    } catch {}
  });
})();
