(() => {
  for (const tv of ['top', 'bottom']) {
    const card = document.querySelector('#status-' + tv).closest('section'),
      label = document.createElement('label'),
      select = document.createElement('select'),
      button = document.createElement('button'),
      row = document.createElement('div');
    label.htmlFor = 'input-' + tv;
    label.textContent = 'Displayed input';
    select.id = label.htmlFor;
    select.style.cssText =
      'padding:12px;background:#0e1623;color:white;border:1px solid #344661;border-radius:10px;font:inherit';
    for (const [value, text] of [
      ['hdmi1', 'HDMI 1'],
      ['hdmi2', 'HDMI 2'],
      ['hdmi3', 'HDMI 3'],
      ['av', 'AV'],
      ['home', 'Fire TV Home'],
    ]) {
      const option = document.createElement('option');
      option.value = value;
      option.textContent = text;
      select.append(option);
    }
    button.textContent = 'Switch input';
    row.className = 'row';
    row.append(select, button);
    card.append(label, row);
    button.onclick = async () => {
      button.disabled = true;
      const notice = document.querySelector('#notice');
      notice.textContent = 'Switching ' + tv + ' TV input…';
      try {
        const response = await fetch('/api/command', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ tv, action: 'inputSet', url: select.value }),
        });
        const data = await response.json();
        if (!response.ok) throw Error(data.error);
        notice.textContent = data.results
          .map((r) => `${r.tv} TV: ${r.ok ? r.message : r.error}`)
          .join(' · ');
      } catch (e) {
        notice.textContent = e.message;
      } finally {
        button.disabled = false;
      }
    };
  }
  const help = document.createElement('p');
  help.textContent =
    'Inputs: say “switch bottom TV to HDMI 1,” “change top TV input to HDMI two,” or “switch both TVs to Fire TV.” AV is also supported. Without a TV name, your selected default applies.';
  document.querySelector('#cards').before(help);
})();
