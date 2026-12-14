(() => {
  const el = (tag, text, cls) => {
    const e = document.createElement(tag);
    if (text !== undefined) e.textContent = text;
    if (cls) e.className = cls;
    return e;
  };
  const button = (text, fn) => {
    const b = el('button', text);
    b.type = 'button';
    b.onclick = async () => {
      b.disabled = true;
      try {
        await fn();
      } catch (e) {
        status.textContent = e.message;
      } finally {
        b.disabled = false;
      }
    };
    return b;
  };
  let status;
  async function api(path, body) {
    const r = await fetch(
      '/api/stella/' + path,
      body === undefined
        ? {}
        : {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
          },
    );
    const data = await r.json();
    if (!r.ok) throw Error(data.error || 'Request failed.');
    return data;
  }
  document.addEventListener('DOMContentLoaded', () => {
    if (location.protocol === 'https:') return;
    const settings = document.querySelector('.settings > div');
    const section = el('section', undefined, 'experience-group');
    section.id = 'stella-saved-memory';
    section.append(
      el('h3', 'Stella · saved memory'),
      el(
        'p',
        'Save facts and preferences you want Stella to keep across restarts. Say “remember that my favorite team is…” or “what do you remember about me?”',
        'settings-hint',
      ),
    );
    const toggleLabel = el('label', undefined, 'inline-check'),
      toggle = el('input');
    toggle.type = 'checkbox';
    toggle.disabled = true;
    toggleLabel.append(toggle, document.createTextNode('Use saved memories in replies'));
    section.append(toggleLabel);
    const count = el('p', 'Loading saved memory…', 'settings-hint');
    section.append(count);
    const details = el('details', undefined, 'stella-memory-details');
    details.append(el('summary', 'Review, add or edit saved memories'));
    section.append(details);
    const list = el('div', undefined, 'stella-memory-list'),
      form = el('form'),
      label = el('input'),
      text = el('textarea'),
      category = el('select');
    let editingId;
    label.maxLength = 80;
    label.placeholder = 'Optional short label';
    label.setAttribute('aria-label', 'Memory label');
    text.required = true;
    text.maxLength = 400;
    text.rows = 3;
    text.setAttribute('aria-label', 'Memory text');
    text.placeholder = 'A fact or preference to remember';
    category.setAttribute('aria-label', 'Memory category');
    category.replaceChildren(
      ...[
        ['fact', 'Fact'],
        ['preference', 'Preference'],
        ['device', 'Device note'],
        ['routine', 'Routine note'],
      ].map(([v, t]) => new Option(t, v)),
    );
    for (const [title, field] of [
      ['Label (optional)', label],
      ['Memory', text],
      ['Category', category],
    ]) {
      const wrap = el('label', title);
      wrap.append(field);
      form.append(wrap);
    }
    const save = el('button', 'Save memory');
    save.type = 'submit';
    const cancel = button('Cancel edit', () => {
      editingId = undefined;
      form.reset();
      save.textContent = 'Save memory';
      cancel.hidden = true;
    });
    cancel.hidden = true;
    const row = el('div', undefined, 'row');
    row.append(save, cancel);
    form.append(row);
    details.append(list, form);
    status = el('p', undefined, 'settings-hint');
    status.setAttribute('role', 'status');
    section.append(status);
    const clear = button('Delete all saved memories', () => {
        confirmClear.hidden = false;
      }),
      confirmClear = el('div', undefined, 'row');
    confirmClear.hidden = true;
    confirmClear.append(
      el('span', 'Delete every saved memory?'),
      button('Delete all', async () => {
        render(await api('memory', { operation: 'clear' }));
        confirmClear.hidden = true;
        status.textContent = 'All saved memories deleted. Personality settings are unchanged.';
      }),
      button('Keep memories', () => {
        confirmClear.hidden = true;
      }),
    );
    section.append(
      clear,
      confirmClear,
      el(
        'p',
        'These saved facts require an explicit save. Relevant facts are sent to your selected model, including Live when its memory is enabled. Automatic Live conversation history is managed separately in Live conversation memory. Memory changes reset temporary conversation context; earlier visible chat messages remain until New conversation. Personality settings are separate.',
        'settings-hint',
      ),
    );
    settings.append(section);
    function render(data) {
      toggle.disabled = false;
      toggle.checked = data.enabled;
      count.textContent =
        data.entries.length +
        ' / ' +
        data.limit +
        ' saved memories' +
        (data.enabled ? '' : ' · recall paused');
      list.replaceChildren();
      if (!data.entries.length) list.append(el('p', 'No saved memories yet.'));
      for (const item of data.entries) {
        const card = el('article', undefined, 'stella-memory-item');
        card.append(
          el('strong', item.label),
          el('p', item.text),
          el('small', item.category + ' · Updated ' + new Date(item.updatedAt).toLocaleString()),
        );
        const controls = el('div', undefined, 'row');
        controls.append(
          button('Edit', () => {
            editingId = item.id;
            label.value = item.label;
            text.value = item.text;
            category.value = item.category;
            save.textContent = 'Save changes';
            cancel.hidden = false;
            text.focus();
          }),
          button('Delete', async () => {
            render(await api('memory', { operation: 'remove', id: item.id }));
            status.textContent = 'Saved memory deleted.';
            if (editingId === item.id) {
              editingId = undefined;
              form.reset();
              save.textContent = 'Save memory';
              cancel.hidden = true;
            }
          }),
        );
        card.append(controls);
        list.append(card);
      }
    }
    async function refresh() {
      try {
        render(await api('memory'));
      } catch (e) {
        status.textContent = e.message;
      }
    }
    form.onsubmit = async (e) => {
      e.preventDefault();
      save.disabled = true;
      try {
        const item = {
          text: text.value,
          label: label.value,
          category: category.value,
          ...(editingId ? { id: editingId } : {}),
        };
        render(await api('memory', { operation: 'save', item }));
        editingId = undefined;
        form.reset();
        save.textContent = 'Save memory';
        cancel.hidden = true;
        status.textContent = 'Memory saved. Stella can use it in future conversations.';
      } catch (e) {
        status.textContent = e.message;
      } finally {
        save.disabled = false;
      }
    };
    toggle.onchange = async () => {
      toggle.disabled = true;
      try {
        render(await api('memory', { operation: 'configure', enabled: toggle.checked }));
        status.textContent = toggle.checked
          ? 'Saved memory recall enabled.'
          : 'Saved memory recall paused. Your items are still saved.';
      } catch (e) {
        status.textContent = e.message;
        await refresh();
      }
    };
    details.ontoggle = () => {
      if (details.open) refresh();
    };
    window.addEventListener('stella:memory', refresh);
    refresh();
    const debug = el('section', undefined, 'experience-group');
    debug.id = 'stella-diagnostics';
    debug.append(
      el('h3', 'Stella · debugging history'),
      el(
        'p',
        'Recent activity already records device events. This view links requests to routing decisions, validated plans, timings, results and failures. It is kept separately from personal memory.',
        'settings-hint',
      ),
    );
    const debugDetails = el('details');
    debugDetails.append(el('summary', 'Review request details'));
    const debugStatus = el('p', undefined, 'settings-hint'),
      history = el('div', undefined, 'stella-debug-list'),
      filter = el('select');
    filter.setAttribute('aria-label', 'Debug outcome');
    filter.replaceChildren(
      ...[
        ['', 'All outcomes'],
        ['failed', 'Failed'],
        ['unavailable', 'Unavailable'],
        ['canceled', 'Canceled'],
        ['interrupted', 'Interrupted'],
        ['running', 'Running'],
        ['completed', 'Completed'],
      ].map(([v, t]) => new Option(t, v)),
    );
    const actions = el('div', undefined, 'row'),
      download = el('a', 'Download debug history');
    download.href = '/api/stella/diagnostics/export';
    download.download = 'stella-debug-history.json';
    actions.append(
      filter,
      button('Refresh debugging history', loadDebug),
      button('Copy latest report', async () => {
        const data = await api('diagnostics');
        if (!data.entries.length) {
          debugStatus.textContent = 'No request report is available yet.';
          return;
        }
        await copyReport(data.entries[0]);
      }),
      download,
      button('Clear debugging history', async () => {
        await api('diagnostics', { operation: 'clear' });
        await loadDebug();
      }),
    );
    debugDetails.append(actions, debugStatus, history);
    debug.append(
      debugDetails,
      el(
        'p',
        'By default, activity and diagnostic history stay in memory until restart. Optional persistent diagnostics can contain request text. Treat exports as private. Clearing this view does not clear Recent activity or saved memory.',
        'settings-hint',
      ),
    );
    settings.append(debug);
    async function copyReport(entry) {
      const report = window.StellaDebugView.report(entry);
      try {
        await navigator.clipboard.writeText(report);
        debugStatus.textContent = 'Request report copied. Review it before sharing.';
      } catch {
        const box = el('textarea');
        box.readOnly = true;
        box.rows = 10;
        box.value = report;
        box.setAttribute('aria-label', 'Request report to copy');
        history.prepend(box);
        box.focus();
        box.select();
        debugStatus.textContent =
          'Clipboard access is unavailable. The report is selected for you to copy.';
      }
    }
    async function loadDebug() {
      try {
        const data = await api('diagnostics'),
          events = data.entries.filter((e) => !filter.value || e.state === filter.value);
        debugStatus.textContent =
          data.warning ||
          events.length +
            ' matching requests · maximum ' +
            data.limit +
            ' / ' +
            data.retentionDays +
            ' days';
        history.replaceChildren();
        if (!events.length) history.append(el('p', 'No matching requests recorded yet.'));
        for (const entry of events) {
          const item = el('details', undefined, 'stella-debug-item'),
            view = window.StellaDebugView.timeline(entry);
          item.append(
            el(
              'summary',
              new Date(entry.startedAt).toLocaleString() +
                ' · ' +
                entry.source +
                ' · ' +
                entry.state +
                (Number.isFinite(entry.elapsedMs)
                  ? ' · ' + (entry.elapsedMs / 1000).toFixed(2) + 's'
                  : ''),
            ),
          );
          const request = view.find((e) => e.label === 'Heard')?.detail;
          item.append(
            el('p', request || 'General conversation text is not recorded here.'),
            el('small', 'Request ' + entry.id + (entry.model ? ' · ' + entry.model : '')),
            button('Copy this request report', () => copyReport(entry)),
          );
          const timeline = el('ol', undefined, 'stella-debug-timeline');
          for (const event of view) {
            const row = el('li');
            row.append(
              el('strong', '+' + (event.elapsedMs / 1000).toFixed(2) + 's · ' + event.label),
              el('p', event.detail),
            );
            timeline.append(row);
          }
          item.append(timeline);
          const raw = el('details');
          raw.append(
            el('summary', 'Technical details'),
            el(
              'pre',
              JSON.stringify(
                { events: entry.events, deviceActivity: entry.activity || [] },
                null,
                2,
              ),
            ),
          );
          item.append(raw);
          history.append(item);
        }
      } catch (e) {
        debugStatus.textContent = e.message;
      }
    }

    filter.onchange = loadDebug;
    debugDetails.ontoggle = () => {
      if (debugDetails.open) loadDebug();
    };
    window.addEventListener('stella:result', () => {
      if (debugDetails.open) loadDebug();
    });
  });
})();
