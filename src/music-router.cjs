function createMusicRouter({ music }) {
  return async (req, res, json) => {
    const u = new URL(req.url, 'http://localhost:8765');
    if (!u.pathname.startsWith('/api/music/')) return false;
    if (req.method === 'GET' && u.pathname === '/api/music/status') {
      json(200, u.searchParams.get('refresh') === '1' ? await music.refresh() : music.status());
      return true;
    }
    if (req.method !== 'POST') {
      json(405, { error: 'Use POST' });
      return true;
    }
    if (!['http://localhost:8765'].includes(req.headers.origin)) {
      json(403, { error: 'Invalid origin' });
      return true;
    }
    let body = '';
    for await (const part of req) {
      body += part;
      if (body.length > 16000) throw Error('Music request too large.');
    }
    const input = JSON.parse(body || '{}');
    if (u.pathname === '/api/music/config') json(200, await music.configure(input));
    else if (u.pathname === '/api/music/players') json(200, { players: await music.players() });
    else if (u.pathname === '/api/music/search') json(200, { choices: await music.search(input) });
    else if (u.pathname === '/api/music/execute') json(200, await music.execute(input));
    else if (u.pathname === '/api/music/focus') json(200, await music.focus(input));
    else json(404, { error: 'Unknown music request.' });
    return true;
  };
}
module.exports = { createMusicRouter };
