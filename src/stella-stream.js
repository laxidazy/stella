// Shared wire reader and incremental JSON-string decoder. Never expose routing JSON.
(function (root) {
  function routeReplyPrefix(raw) {
    const match = /^\s*\{\s*"kind"\s*:\s*"(?:answer|clarify)"\s*,\s*"reply"\s*:\s*"/.exec(raw);
    if (!match) return null;
    let text = '';
    const escapes = { '"': '"', '\\': '\\', '/': '/', b: '\b', f: '\f', n: '\n', r: '\r', t: '\t' };
    for (let i = match[0].length; i < raw.length; i++) {
      const c = raw[i];
      if (c === '"') break;
      if (c.charCodeAt(0) < 32) return null;
      if (c === '\\') {
        const escaped = raw[++i];
        if (escaped === undefined) break;
        if (escaped === 'u') {
          const hex = raw.slice(i + 1, i + 5);
          if (hex.length < 4) break;
          if (!/^[0-9a-f]{4}$/i.test(hex)) return null;
          text += String.fromCharCode(parseInt(hex, 16));
          i += 4;
        } else {
          if (!(escaped in escapes)) return null;
          text += escapes[escaped];
        }
      } else text += c;
      if (text.length > 4000) return null;
    }
    if (/[\uD800-\uDBFF]$/.test(text)) text = text.slice(0, -1);
    return text;
  }
  async function readChatStream(body, { onText = () => {}, onResult = () => {} } = {}) {
    if (!body?.getReader) throw Error('This browser cannot stream Stella’s replies.');
    const reader = body.getReader(),
      decoder = new TextDecoder();
    let buffer = '',
      result = null,
      total = 0,
      done = false;
    function line(value) {
      if (!value.trim()) return;
      const event = JSON.parse(value);
      if (result) throw Error('Unexpected data after Stella’s completed reply.');
      if (event.type === 'text') {
        if (typeof event.text !== 'string') throw Error('Invalid reply fragment.');
        onText(event.text);
      } else if (event.type === 'result') {
        result = event.data;
        onResult(result);
      } else if (event.type === 'error')
        throw Error(event.error || 'Stella could not finish her reply.');
      else if (event.type !== 'ping') throw Error('Unknown reply event.');
    }
    try {
      while (true) {
        const item = await reader.read();
        if (item.done) {
          done = true;
          break;
        }
        total += item.value.byteLength;
        if (total > 250000) throw Error('Stella’s reply stream was too large.');
        buffer += decoder.decode(item.value, { stream: true });
        let i;
        while ((i = buffer.indexOf('\n')) >= 0) {
          line(buffer.slice(0, i));
          buffer = buffer.slice(i + 1);
        }
      }
      buffer += decoder.decode();
      if (buffer.trim()) line(buffer);
      if (!result) throw Error('Stella’s reply was interrupted before completion.');
      return result;
    } finally {
      if (!done) await reader.cancel().catch(() => {});
      reader.releaseLock();
    }
  }
  const api = { routeReplyPrefix, readChatStream };
  if (typeof module !== 'undefined') module.exports = api;
  else root.StellaStream = api;
})(typeof window === 'undefined' ? globalThis : window);
