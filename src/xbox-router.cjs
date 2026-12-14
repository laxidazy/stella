const fs = require('node:fs'),
  path = require('node:path');
function createXboxRouter({ xbox, xboxAuth, queue }) {
  return async (req, res, json) => {
    const u = new URL(req.url, 'http://localhost:8765');
    if (req.method === 'GET' && u.pathname === '/xbox-ui.js') {
      res.writeHead(200, {
        'Content-Type': 'text/javascript; charset=utf-8',
        'Cache-Control': 'no-store',
      });
      res.end(fs.readFileSync(path.join(__dirname, 'xbox-ui.js')));
      return true;
    }
    if (!u.pathname.startsWith('/api/xbox/')) return false;
    if (req.method === 'GET' && u.pathname === '/api/xbox/status') {
      json(200, await xbox.status(u.searchParams.get('force') === '1'));
      return true;
    }
    if (req.method === 'GET' && u.pathname === '/api/xbox/art') {
      json(200, await xbox.artwork(u.searchParams.get('id')));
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
    let text = '';
    for await (const chunk of req) {
      text += chunk;
      if (text.length > 4096) throw Error('Request too large');
    }
    const input = JSON.parse(text || '{}');
    const locked = () => queue.pending('bottom') > 0 || queue.pending('xbox') > 0;
    switch (u.pathname) {
      case '/api/xbox/connect':
        json(200, await xboxAuth.start());
        break;
      case '/api/xbox/cancel-signin':
        json(200, await xboxAuth.cancelSignIn());
        break;
      case '/api/xbox/disconnect':
        if (locked())
          throw Error('Wait for bottom TV/Xbox commands to finish before disconnecting.');
        json(200, await xbox.disconnect());
        break;
      case '/api/xbox/discover':
        json(200, { consoles: await xbox.discover() });
        break;
      case '/api/xbox/select':
        if (locked())
          throw Error('Wait for bottom TV/Xbox commands to finish before changing consoles.');
        json(200, await xbox.select(input.id));
        break;
      case '/api/xbox/library':
        json(200, { apps: await xbox.library() });
        break;
      case '/api/xbox/edit':
        if (locked())
          throw Error('Wait for bottom TV/Xbox commands to finish before editing shortcuts.');
        json(200, { apps: xbox.edit(input) });
        break;
      default:
        json(404, { error: 'Unknown Xbox route' });
    }
    return true;
  };
}
module.exports = { createXboxRouter };
