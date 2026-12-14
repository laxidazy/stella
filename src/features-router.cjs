const fs = require('node:fs'),
  path = require('node:path');
function createFeaturesRouter({
  activity,
  queue,
  catalog,
  live,
  routines,
  runRoutine,
  timers,
  savedBin,
  command,
  cancelOperations,
}) {
  return async function route(req, res, json) {
    const u = new URL(req.url, 'http://localhost:8765');
    if (
      req.method === 'GET' &&
      ['/features-ui.js', '/quick-controls-ui.js', '/particle-background.js'].includes(u.pathname)
    ) {
      res.writeHead(200, {
        'Content-Type': 'text/javascript; charset=utf-8',
        'Cache-Control': 'no-store',
      });
      res.end(fs.readFileSync(path.join(__dirname, u.pathname.slice(1))));
      return true;
    }
    const routes = [
      '/api/activity',
      '/api/live',
      '/api/apps',
      '/api/routines',
      '/api/routines/run',
      '/api/timers',
      '/api/saved-bin/edit',
      '/api/saved-bin/play',
      '/api/operations',
    ];
    if (!routes.includes(u.pathname)) return false;
    if (req.method === 'GET') {
      if (u.pathname === '/api/activity')
        json(200, {
          entries: activity.list({
            tv: u.searchParams.get('tv') || undefined,
            limit: u.searchParams.get('limit') || 100,
          }),
        });
      else if (u.pathname === '/api/live') {
        if (u.searchParams.get('force') === '1') live.invalidate();
        json(200, await live.get());
      } else if (u.pathname === '/api/apps') json(200, catalog.list(u.searchParams.get('tv')));
      else if (u.pathname === '/api/routines') json(200, { routines: routines.list() });
      else if (u.pathname === '/api/timers') json(200, { timers: timers.list() });
      else if (u.pathname === '/api/operations') json(200, { jobs: queue.list() });
      else json(405, { error: 'Use POST' });
      return true;
    }
    if (req.method !== 'POST') {
      json(405, { error: 'Use GET or POST' });
      return true;
    }
    if (!['http://localhost:8765'].includes(req.headers.origin)) {
      json(403, { error: 'Invalid origin' });
      return true;
    }
    let text = '';
    for await (const chunk of req) {
      text += chunk;
      if (text.length > 24000) throw Error('Request too large');
    }
    const input = JSON.parse(text || '{}');
    if (u.pathname === '/api/apps') {
      if (input.operation === 'scan')
        json(
          200,
          await queue.run(input.tv, () => catalog.scan(input.tv), {
            kind: 'catalog',
            label: 'Scan app catalog',
            cancelable: false,
          }),
        );
      else if (input.operation === 'edit')
        json(
          200,
          catalog.update(input.tv, input.package, input.name, input.aliases, input.favorite),
        );
      else throw Error('Choose scan or edit.');
    } else if (u.pathname === '/api/operations') {
      json(200, cancelOperations(input.tv, input.scope, input.kind));
      live.invalidate();
    } else if (u.pathname === '/api/routines') {
      if (input.operation === 'remove') {
        routines.remove(input.id);
        activity.add({ action: 'routineEdit', outcome: 'removed', message: 'Routine removed.' });
        json(200, { ok: true });
      } else {
        const item = routines.save(input);
        activity.add({
          action: 'routineEdit',
          outcome: 'saved',
          message: 'Saved routine: ' + item.name,
        });
        json(200, item);
      }
    } else if (u.pathname === '/api/routines/run')
      json(200, await runRoutine(input.id || input.name));
    else if (u.pathname === '/api/timers') {
      if (input.operation && !['cancel', 'schedule'].includes(input.operation))
        throw Error('Choose schedule or cancel.');
      json(
        200,
        input.operation === 'cancel'
          ? timers.cancel(input.tv, input.id)
          : timers.schedule(input.tv, input.minutes),
      );
    } else if (u.pathname === '/api/saved-bin/edit') {
      const video = savedBin.update(input.id, input);
      activity.add({
        action: 'savedBinEdit',
        outcome: input.remove ? 'removed' : 'updated',
        message: input.remove ? 'Saved link removed.' : 'Saved video details updated.',
      });
      json(200, { ok: true, video });
    } else if (u.pathname === '/api/saved-bin/play') {
      const video = input.id
        ? savedBin.list().find((v) => v.id === input.id)
        : savedBin.random(input.filter || '');
      if (!video) throw Error('Saved video not found.');
      if (!['top', 'bottom'].includes(input.tv)) throw Error('Choose top or bottom TV.');
      const detail = await command(
        input.tv,
        'video',
        'https://www.youtube.com/watch?v=' + video.id,
      );
      savedBin.markPlayed(video.id);
      json(200, { message: detail.message });
    } else {
      json(405, { error: 'Read-only endpoint' });
    }
    return true;
  };
}
module.exports = { createFeaturesRouter };
