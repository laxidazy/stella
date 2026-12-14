(() => {
  const sources = new Map(),
    terminal = new Set(['finished', 'attention', 'stopped']);
  let root,
    title,
    detail,
    elapsed,
    workLine,
    server = null,
    lastPoll = 0,
    polling = false;
  const seenTasks = new Set();
  const labels = {
    ready: 'Ready',
    listening: 'Listening',
    thinking: 'Thinking',
    queued: 'Queued',
    working: 'Working',
    speaking: 'Speaking',
    finished: 'Finished',
    attention: 'Needs attention',
    stopped: 'Stopped',
  };
  const rank = {
    listening: 9,
    speaking: 8,
    working: 7,
    thinking: 6,
    queued: 5,
    attention: 4,
    stopped: 3,
    finished: 2,
    ready: 0,
  };
  function set(source, data) {
    sources.set(source, { ...data, at: Date.now() });
    render();
  }
  function clear(source) {
    sources.delete(source);
    render();
  }
  function result(source, data) {
    set(source, {
      state: data.canceled
        ? 'stopped'
        : data.error ||
            data.liveUnavailable ||
            data.results?.some((r) => !r.ok || r.confirmation === 'unverified')
          ? 'attention'
          : data.kind === 'clarify'
            ? 'attention'
            : 'finished',
      label: data.reply || data.message || data.error || 'Request finished.',
    });
  }
  function render() {
    if (!root) return;
    const now = Date.now();
    for (const [key, s] of sources)
      if (terminal.has(s.state) && now - s.at > 10000) sources.delete(key);
    const runningTasks =
        server?.tasks?.tasks?.filter((t) => t.state === 'running' || t.state === 'stopping') || [],
      running = runningTasks[0],
      waiting = server?.tasks?.tasks?.filter((t) => t.state === 'queued') || [],
      active = server?.active?.find(
        (t) => t.stage !== 'queued' && (!running || t.source !== 'gemini_live'),
      );
    let task = running
      ? {
          state: 'working',
          label: running.detail || running.label,
          at: now - running.elapsedMs,
          task: running,
        }
      : active
        ? {
            state: /routing|context|first_text/.test(active.stage) ? 'thinking' : 'working',
            label: active.detail || active.label,
            at: now - active.elapsedMs,
          }
        : waiting.length
          ? { state: 'queued', label: waiting[0].label, at: waiting[0].queuedAt }
          : null;
    const candidates = [...sources.values(), ...(task ? [task] : [])].sort(
        (a, b) => (rank[b.state] || 0) - (rank[a.state] || 0) || b.at - a.at,
      ),
      current = candidates[0] || {
        state: 'ready',
        label: 'Microphone off. Ready when you are.',
        at: now,
      };
    const state = labels[current.state] || current.state,
      body = String(current.label || '').slice(0, 300);
    if (title.textContent !== state) title.textContent = state;
    if (detail.textContent !== body) detail.textContent = body;
    root.dataset.state = current.state;
    const seconds = Math.max(0, Math.floor((now - current.at) / 1000));
    elapsed.textContent = ['thinking', 'queued', 'working'].includes(current.state)
      ? seconds + 's elapsed'
      : '';
    let extra = running
      ? (running.elapsedMs >= 12000 ? 'Still working · ' : 'Task · ') +
        running.label +
        (running.total ? ' · ' + (running.completed || 0) + '/' + running.total + ' steps' : '') +
        (runningTasks.length > 1 ? ' · ' + runningTasks.length + ' tasks running' : '') +
        (waiting.length ? ' · ' + waiting.length + ' queued' : '')
      : waiting.length
        ? waiting.length + ' task(s) queued.'
        : '';
    if (lastPoll && now - lastPoll > 8000)
      extra += ' Status connection is stale; a task may still be running.';
    if (workLine.textContent !== extra) workLine.textContent = extra;
    workLine.hidden = !extra;
  }
  window.StellaActivity = {
    set,
    clear,
    result,
    speech(state) {
      if (state === 'speaking') set('speech', { state: 'speaking', label: 'Stella is speaking.' });
      else clear('speech');
    },
    live(s) {
      if (!s.active) {
        clear('live');
        return;
      }
      const state = /speaking/i.test(s.message)
        ? 'speaking'
        : /looking|checking/i.test(s.message)
          ? 'working'
          : s.ready && s.microphone
            ? 'listening'
            : !s.ready
              ? 'thinking'
              : 'ready';
      set('live', { state, label: s.message });
    },
  };
  async function poll() {
    if (polling || document.hidden) return;
    polling = true;
    try {
      const r = await fetch('/api/stella/activity');
      if (!r.ok) throw Error();
      server = await r.json();
      lastPoll = Date.now();
      sources.delete('connection');
      for (const task of server.tasks?.tasks || []) {
        seenTasks.add(task.id);
        if (task.state === 'running') window.StellaLive?.progress?.(task);
      }
      for (const item of server.tasks?.recent || [])
        if (seenTasks.delete(item.id))
          result('background-task', {
            ...item,
            canceled: item.state === 'canceled',
            error: item.state === 'failed' ? item.reply : undefined,
          });
      render();
    } catch {
      if (!lastPoll || Date.now() - lastPoll > 8000)
        set('connection', {
          state: 'attention',
          label:
            'Activity status is unavailable. A task may still be running; check before retrying.',
        });
      else render();
    } finally {
      polling = false;
    }
  }
  document.addEventListener('DOMContentLoaded', () => {
    const el = (tag, text, cls) => {
      const e = document.createElement(tag);
      if (text) e.textContent = text;
      if (cls) e.className = cls;
      return e;
    };
    root = el('div', null, 'stella-status');
    root.id = 'stella-activity';
    root.setAttribute('aria-label', 'Stella activity');
    const announcement = el('div');
    announcement.setAttribute('role', 'status');
    announcement.setAttribute('aria-live', 'polite');
    const row = el('div', null, 'stella-status-heading'),
      dot = el('span', null, 'stella-status-dot');
    dot.setAttribute('aria-hidden', 'true');
    title = el('strong');
    elapsed = el('small');
    row.append(dot, title, elapsed);
    detail = el('p');
    announcement.append(row, detail);
    workLine = el('p', null, 'settings-hint');
    const history = el('button', 'View request history');
    history.type = 'button';
    history.onclick = () => {
      const settings = document.querySelector('.settings'),
        debug = document.querySelector('#stella-diagnostics');
      settings.open = true;
      debug.querySelector('details').open = true;
      debug.scrollIntoView({ block: 'start', behavior: 'smooth' });
    };
    root.append(announcement, workLine, history);
    document.querySelector('#stella-live-trial > h2').after(root);
    render();
    poll();
  });
  const timer = setInterval(() => {
    render();
    poll();
  }, 2000);
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) poll();
  });
  window.addEventListener('pagehide', () => clearInterval(timer));
})();
