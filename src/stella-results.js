(function (root) {
  function summarizeResults(data = {}) {
    const prefix = data.canceled
      ? (data.message || 'Stopped. Device requests already sent remain in effect.') + ' '
      : '';
    if (!data.results?.length)
      return (
        prefix +
        (data.error ||
          (!data.canceled ? data.message : '') ||
          (!data.canceled ? 'No device actions were requested.' : ''))
      );
    return (
      prefix +
      data.results
        .map((r) => {
          const device =
            r.tv === 'music'
              ? 'Music'
              : String(r.action || '').startsWith('xbox')
                ? 'Xbox'
                : r.tv === 'top'
                  ? 'Top TV'
                  : 'Bottom TV';
          if (!r.ok) return device + ': ' + (r.error || 'The request failed.');
          if (r.confirmation === 'confirmed')
            return device + ': ' + (r.message || 'Result confirmed.');
          if (r.confirmation === 'unverified')
            return device + ': Request sent; the result has not been confirmed.';
          if (['mirrorStart', 'mirrorStop'].includes(r.action) && r.senderSelectionRequired)
            return device + ': ' + r.message;
          if (r.action === 'xboxLaunch' && r.resolvedTitle)
            return (
              device +
              ': ' +
              (r.launchNotice ? r.launchNotice + ' ' : '') +
              'Launch request sent for ' +
              String(r.resolvedTitle).replace(/[®™]/g, '') +
              '. Game startup has not been verified.'
            );
          return (
            device +
            ': ' +
            (r.launchNotice ? r.launchNotice + ' ' : '') +
            'Request sent. The final result has not been verified.'
          );
        })
        .join(' ')
    );
  }
  function commandReply(data = {}, personality = {}, random = Math.random) {
    const summary = summarizeResults(data),
      rows = data.results || [];
    if (
      !personality.shortAcknowledgements ||
      data.canceled ||
      data.error ||
      !rows.length ||
      rows.some((r) => !r.ok || r.confirmation !== 'confirmed')
    )
      return summary;
    const roll = random(),
      address =
        roll < 0.08 ? personality.occasionalTitle : roll < 0.35 ? personality.everydayName : '';
    return (address ? 'All set, ' + address + '. ' : 'All set. ') + summary;
  }
  if (typeof module !== 'undefined') module.exports = { summarizeResults, commandReply };
  else {
    root.summarizeStellaResults = summarizeResults;
    root.stellaCommandReply = commandReply;
  }
})(typeof window === 'undefined' ? globalThis : window);
