(function (root) {
  const clean = (v) =>
    String(v ?? '')
      .replace(/\bAQ\.[A-Za-z0-9_-]{20,}/g, '[redacted key]')
      .replace(/\bBearer\s+[^\s,;]+/gi, 'Bearer [redacted]')
      .replace(
        /\b((?:access|refresh|id)[_-]?token|authorization|password|passcode|secret|api[_ -]?key|cookie)\s*(?:[:=]|\bis\b)\s*[^\s,;]+/gi,
        '$1=[redacted]',
      )
      .replace(/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g, '[redacted token]')
      .slice(0, 1500);
  const target = (v) =>
    v === 'music'
      ? 'Music'
      : v === 'top'
        ? 'Top TV'
        : v === 'bottom'
          ? 'Bottom TV'
          : v === 'both'
            ? 'Both TVs'
            : 'Device';
  const action = (v) =>
    String(v || 'request')
      .replace(/([a-z])([A-Z])/g, '$1 $2')
      .toLowerCase();
  function timeline(entry) {
    const rows = [],
      add = (e, label, detail = '') => {
        const value = clean(detail);
        if (rows.at(-1)?.label === label && rows.at(-1)?.detail === value) return;
        rows.push({
          time: e.time || entry.startedAt,
          elapsedMs: e.elapsedMs ?? Math.max(0, (e.time || entry.startedAt) - entry.startedAt),
          label,
          detail: value,
        });
      };
    for (const e of entry.events || []) {
      if (
        ['heard', 'device_request', 'music_request', 'game_title_match'].includes(e.stage) &&
        e.request
      ) {
        if (!rows.some((r) => r.label === 'Heard' && r.detail === clean(e.request)))
          add(e, 'Heard', e.request);
        if (e.resolvedTitle) add(e, 'Matched game', e.resolvedTitle);
      } else if (e.stage === 'routed') add(e, 'Interpreted', e.interpretedRequest || e.kind);
      else if (e.stage === 'clarification_resolved')
        add(e, 'Clarification resolved', e.request + ' → ' + e.resolvedRequest);
      else if (['validated_plan', 'plan_ready'].includes(e.stage) && e.plan)
        add(
          e,
          'Planned',
          (e.plan.steps || [])
            .map(
              (s, i) =>
                i +
                1 +
                '. ' +
                target(s.tv) +
                ': ' +
                action(s.action) +
                (s.query ? ' · ' + s.query : ''),
            )
            .join('\n'),
        );
      else if (e.stage === 'queued') add(e, 'Queued', 'Waiting for earlier tasks.');
      else if (e.stage === 'connection_check') add(e, 'Connection check', e.detail || e.message);
      else if (e.stage === 'connection')
        add(
          e,
          e.state === 'reconnecting' ? 'Recovering connection' : 'Connection',
          target(e.tv) + ': ' + (e.message || e.state),
        );
      else if (e.stage === 'command_sent') add(e, 'Sent', target(e.tv) + ': ' + action(e.action));
      else if (['command_result', 'step_result'].includes(e.stage)) {
        const r = e.result || e;
        add(
          e,
          r.ok === false
            ? 'Failed'
            : r.confirmation === 'confirmed'
              ? 'Confirmed'
              : r.confirmation === 'unverified'
                ? 'Not verified'
                : 'Requested',
          target(r.tv) + ': ' + (r.error || r.message || action(r.action)),
        );
      } else if (e.stage === 'command_failed') add(e, 'Failed', target(e.tv) + ': ' + e.error);
      else if (['progress', 'checking'].includes(e.stage)) add(e, 'Working', e.detail);
      else if (['failed', 'canceled', 'interrupted', 'unavailable'].includes(e.stage))
        add(
          e,
          e.stage[0].toUpperCase() + e.stage.slice(1),
          e.error ||
            e.message ||
            e.reason ||
            e.results
              ?.map((r) => r.error || r.message)
              .filter(Boolean)
              .join('\n') ||
            'See the command results below.',
        );
      else if (e.stage === 'completed')
        add(
          e,
          e.kind === 'clarify'
            ? 'Needs clarification'
            : e.results?.some((r) => r.confirmation !== 'confirmed')
              ? 'Finished · see verification'
              : 'Finished',
          e.kind === 'clarify'
            ? 'No new action was confirmed.'
            : e.results?.length
              ? e.results
                  .map(
                    (r) =>
                      target(r.tv) + ': ' + (r.error || r.message || r.confirmation || 'requested'),
                  )
                  .join('\n')
              : 'Reply or lookup finished.',
        );
      else if (e.stage === 'delegated_result' && e.childRequestId)
        add(e, 'Linked request', e.childRequestId);
    }
    if (!rows.length)
      add({ time: entry.startedAt }, 'Request', entry.state || 'No detailed events were recorded.');
    return rows;
  }
  function report(entry) {
    return [
      'Stella request report',
      'Request: ' + clean(entry.id),
      'Source: ' + clean(entry.source),
      'Outcome: ' + clean(entry.state),
      'Started: ' + new Date(entry.startedAt).toISOString(),
      'Duration: ' +
        (Number.isFinite(entry.elapsedMs)
          ? (entry.elapsedMs / 1000).toFixed(2) + ' seconds'
          : 'still running'),
      '',
      ...timeline(entry).map(
        (r) => '+' + (r.elapsedMs / 1000).toFixed(2) + 's · ' + r.label + '\n' + r.detail,
      ),
      '',
      'No audio is included. A sent or requested action is not a verified result.',
    ].join('\n');
  }
  const api = { timeline, report, clean };
  if (typeof module !== 'undefined') module.exports = api;
  else root.StellaDebugView = api;
})(typeof window === 'undefined' ? globalThis : window);
