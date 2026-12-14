(() => {
  const el = (tag, text) => {
    const e = document.createElement(tag);
    if (text !== undefined) e.textContent = text;
    return e;
  };
  const panel = el('section');
  panel.className = 'card';
  panel.style.marginBottom = '24px';
  const status = el('p', 'Ready.');
  status.setAttribute('role', 'status');
  const list = el('div'),
    filter = el('select'),
    target = el('select');
  for (const [v, t] of [
    ['top', 'Top TV'],
    ['bottom', 'Bottom TV'],
  ]) {
    const o = el('option', t);
    o.value = v;
    target.append(o);
  }
  let videos = [];
  const request = async (url, body) => {
    const r = await fetch(
      url,
      body
        ? {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
          }
        : {},
    );
    const d = await r.json();
    if (!r.ok) throw Error(d.error || 'Request failed');
    return d;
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
  const field = (label, control) => {
    const e = el('label', label);
    e.append(control);
    return e;
  };
  async function update() {
    const d = await request('/api/saved-bin');
    videos = d.videos;
    const selected = filter.value;
    filter.replaceChildren();
    for (const [value, title] of [
      ['', 'All saved videos'],
      ['favorites', 'Favorites'],
      ...[...new Set(videos.map((v) => v.category).filter(Boolean))]
        .sort()
        .map((c) => ['category:' + c, c]),
    ]) {
      const o = el('option', title);
      o.value = value;
      filter.append(o);
    }
    filter.value = [...filter.options].some((o) => o.value === selected) ? selected : '';
    render();
  }
  const selectedFilter = () =>
    filter.value.startsWith('category:') ? filter.value.slice(9) : filter.value;
  function render() {
    list.replaceChildren();
    const visible = videos.filter(
      (v) =>
        !filter.value ||
        (filter.value === 'favorites' ? v.favorite : v.category === selectedFilter()),
    );
    for (const v of visible) {
      const row = el('details');
      row.className = 'feature-item';
      const summary = el('summary', (v.favorite ? '★ ' : '') + v.title);
      const title = el('input');
      title.value = v.title;
      const category = el('input');
      category.value = v.category || '';
      category.placeholder = 'Birds, relaxation, sports…';
      const favorite = el('input');
      favorite.type = 'checkbox';
      favorite.checked = !!v.favorite;
      favorite.style.width = 'auto';
      const link = el('a', 'Open YouTube link');
      link.href = 'https://www.youtube.com/watch?v=' + encodeURIComponent(v.id);
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      row.append(
        summary,
        el(
          'p',
          `${v.channel || ''}${v.lastPlayedAt ? ' · Last played ' + new Date(v.lastPlayedAt).toLocaleString() : ''}`,
        ),
        field('Title', title),
        field('Category', category),
        field('Favorite', favorite),
        link,
        button('Save details', async () => {
          await request('/api/saved-bin/edit', {
            id: v.id,
            title: title.value,
            category: category.value,
            favorite: favorite.checked,
          });
          status.textContent = 'Saved video details updated.';
          await update();
        }),
        button('Play on selected TV', async () => {
          await request('/api/saved-bin/play', { id: v.id, tv: target.value });
          status.textContent = 'Video requested on ' + target.value + ' TV.';
          await update();
        }),
        button('Remove from bin', async () => {
          if (!confirm('Remove “' + v.title + '” from the saved bin?')) return;
          await request('/api/saved-bin/edit', { id: v.id, remove: true });
          await update();
        }),
      );
      list.append(row);
    }
    if (!visible.length) list.append(el('p', 'No saved videos in this selection.'));
  }
  panel.append(
    el('h2', 'Saved video bin'),
    el(
      'p',
      'Save the current video with “save this video.” Organize links below, then play a random selection. Random playback avoids the three most recently played videos where the bin size allows.',
    ),
    field('Filter', filter),
    field('Playback TV', target),
    button('Play random from selection', async () => {
      await request('/api/saved-bin/play', { tv: target.value, filter: selectedFilter() });
      status.textContent = 'Random saved video requested.';
      await update();
    }),
    button('Refresh bin', update),
    status,
    list,
  );
  document.querySelector('#cards').before(panel);
  filter.onchange = render;
  update().catch((e) => (status.textContent = e.message));
})();
