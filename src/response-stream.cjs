// Shared Responses SSE reader. Never accept partial output as a completed answer.
async function readResponseStream(body, { onEvent } = {}) {
  const decoder = new TextDecoder();
  let buffer = '',
    text = '',
    completed = false,
    finalResponse;
  const items = new Map();
  let searched = false;
  function line(raw) {
    if (!raw.startsWith('data:')) return;
    const payload = raw.slice(5).trim();
    if (!payload || payload === '[DONE]') return;
    const event = JSON.parse(payload);
    onEvent?.(event);
    if (event.type === 'response.output_item.done' && event.item)
      items.set(event.item.id || String(event.output_index), event.item);
    if (event.type === 'response.web_search_call.completed') searched = true;
    if (event.type === 'response.output_text.delta') {
      text += event.delta || '';
      if (text.length > 24000)
        throw Error('The model reply was too long. Please ask a shorter question.');
    }
    if (event.type === 'response.completed') {
      if (event.response?.status && event.response.status !== 'completed')
        throw Error('The model did not finish its reply.');
      completed = true;
      finalResponse = event.response;
    }
    if (['response.failed', 'response.incomplete', 'error'].includes(event.type))
      throw Error(
        'The model could not finish. Check your account access and usage limits, then try again.',
      );
  }
  for await (const chunk of body) {
    buffer += decoder.decode(chunk, { stream: true });
    if (buffer.length > 2000000) throw Error('The model stream was too large.');
    let index;
    while ((index = buffer.indexOf('\n')) >= 0) {
      line(buffer.slice(0, index).trim());
      buffer = buffer.slice(index + 1);
      if (completed) break;
    }
    if (completed) break;
  }
  buffer += decoder.decode();
  if (!completed && buffer.trim()) line(buffer.trim());
  if (!completed)
    throw Error(
      'The model connection ended before completion. No new device actions were started.',
    );
  const citations = [];
  let offset = 0,
    finalText = '';
  const output = finalResponse?.output?.length ? finalResponse.output : [...items.values()];
  for (const item of output) {
    if (item.type !== 'message') continue;
    for (const part of item.content || []) {
      if (part.type !== 'output_text') continue;
      if (finalText) {
        finalText += '\n';
        offset++;
      }
      for (const annotation of part.annotations || []) {
        if (annotation.type !== 'url_citation') continue;
        let url;
        try {
          url = new URL(annotation.url);
          if (url.protocol !== 'https:' && url.protocol !== 'http:') continue;
        } catch {
          continue;
        }
        citations.push({
          url: url.href,
          title: String(annotation.title || url.hostname).slice(0, 240),
          start: Number.isInteger(annotation.start_index) ? offset + annotation.start_index : null,
          end: Number.isInteger(annotation.end_index) ? offset + annotation.end_index : null,
        });
      }
      finalText += part.text || '';
      offset = finalText.length;
    }
  }
  text = finalText || text;
  if (!text.trim() || text.length > 24000) throw Error('The model returned no usable answer.');
  const urls = new Set(citations.map((c) => c.url));
  for (const item of citations.length ? [] : output.filter((i) => i.type === 'web_search_call'))
    for (const source of item.action?.sources || []) {
      let url;
      try {
        url = new URL(source.url);
        if (!['https:', 'http:'].includes(url.protocol) || urls.has(url.href)) continue;
      } catch {
        continue;
      }
      citations.push({
        url: url.href,
        title: String(source.title || url.hostname).slice(0, 240),
        start: null,
        end: null,
      });
      urls.add(url.href);
    }
  return {
    text,
    citations: citations.slice(0, 10),
    webSearched:
      searched || output.some((i) => i.type === 'web_search_call' && i.status === 'completed'),
  };
}
module.exports = { readResponseStream };
