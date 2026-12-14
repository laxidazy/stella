const token =
  /\b(?:gh[pousr]_[\w-]{18,}|github_pat_[\w-]{18,}|glpat-[\w-]{18,}|xox[baprs]-[\w-]{10,}|AQ\.[A-Za-z0-9_.-]{20,}|AIza[A-Za-z0-9_-]{20,}|sk-[A-Za-z0-9_-]{16,}|eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)/g;
function redact(value) {
  return String(value ?? '')
    .replace(
      /-----BEGIN (?:[A-Z ]+ )?PRIVATE KEY-----[\s\S]*?(?:-----END (?:[A-Z ]+ )?PRIVATE KEY-----|$)/g,
      '[redacted key]',
    )
    .replace(token, '[redacted key]')
    .replace(
      /([?&](?:key|code|access_token|ticket|token|auth|api_key)=)[^&#\s"']+/gi,
      '$1[redacted]',
    )
    .replace(/(https?:\/\/)[^/\s@]+@/gi, '$1[redacted]@')
    .replace(/\b(?:authorization|cookie|set-cookie)\s*:\s*[^\r\n]+/gi, '[redacted header]')
    .replace(/\bBearer\s+[^\s,;]+/gi, 'Bearer [redacted]')
    .replace(
      /\b((?:access|refresh|id)[_ -]?token|token|authorization|password|passcode|(?:client[_ -]?)?secret|api[_ -]?key|cookie)["']?\s*(?:[:=]|\bis\b)\s*(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[^\r\n]+)/gi,
      '$1=[redacted]',
    );
}
function sensitive(value) {
  const s = String(value ?? '');
  return (
    redact(s) !== s ||
    /\b(password|passcode|api[ _-]?key|access[ _-]?token|refresh[ _-]?token|private[ _-]?key|credit card|social security)\b/i.test(
      s,
    )
  );
}
function diagnosticText(value) {
  return redact(value)
    .replace(/\b[\w.+-]+@[\w.-]+\.[a-z]{2,}\b/gi, '[email]')
    .replace(/\b(?:\d{1,3}\.){3}\d{1,3}(?::\d{1,5})?\b/g, '[address]')
    .replace(/(?:[a-f\d]{2}[:_-]){5}[a-f\d]{2}/gi, '[device]')
    .replace(/([a-z]:[\\/]+users[\\/]+|\/(?:home|Users)\/)[^\\/\s]+/gi, '$1[user]');
}
module.exports = { redact, sensitive, diagnosticText };
