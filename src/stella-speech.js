(function (root) {
  function speechText(text) {
    return String(text)
      .replace(/\uE200[^\uE201]*\uE201/g, '')
      .replace(/\[([^\]]+)\]\(https?:\/\/[^)]+\)/g, '$1')
      .replace(/https?:\/\/\S+/g, '')
      .replace(/[*#`]/g, '')
      .trim();
  }
  function chunks(text) {
    const parts = [];
    let rest = speechText(text).slice(0, 16000);
    while (rest.length) {
      let end = Math.min(220, rest.length);
      if (end < rest.length) {
        const sentence = rest.slice(0, end).search(/[.!?]\s+[^.!?]*$/);
        const space = rest.lastIndexOf(' ', end);
        end = sentence > 60 ? sentence + 1 : space > 40 ? space : end;
      }
      parts.push(rest.slice(0, end).trim());
      rest = rest.slice(end).trim();
    }
    return parts.filter(Boolean);
  }
  function createSpeech({
    synth,
    Utterance,
    getSettings = () => ({}),
    onState = () => {},
    visible = () => true,
  } = {}) {
    let generation = 0,
      active = false;
    function stop() {
      generation++;
      active = false;
      synth?.cancel();
      onState('stopped');
    }
    function speak(text, { enabled = true } = {}) {
      stop();
      if (!enabled || !synth || !Utterance || !visible()) return false;
      const settings = getSettings(),
        parts = chunks(text),
        current = generation;
      const voices = synth.getVoices?.() || [],
        voice =
          voices.find((v) => v.voiceURI === settings.voice) ||
          voices.find((v) => v.lang === 'en-US' && v.default) ||
          voices.find((v) => /^en/i.test(v.lang));
      function next() {
        if (current !== generation || !visible()) {
          if (current === generation) stop();
          return;
        }
        const part = parts.shift();
        if (!part) {
          active = false;
          onState('finished');
          return;
        }
        const utterance = new Utterance(part);
        utterance.lang = voice?.lang || 'en-US';
        if (voice) utterance.voice = voice;
        utterance.rate = Math.min(1.4, Math.max(0.7, Number(settings.rate) || 1));
        utterance.volume = Math.min(
          1,
          Math.max(0, Number.isFinite(Number(settings.volume)) ? Number(settings.volume) : 1),
        );
        utterance.onend = next;
        utterance.onerror = (e) => {
          if (current !== generation) return;
          active = false;
          generation++;
          synth.cancel();
          onState(
            e.error === 'not-allowed'
              ? 'Tap Speak or Preview voice to enable audio in this browser.'
              : 'Speech playback failed. The written answer is still available.',
          );
        };
        active = true;
        onState('speaking');
        synth.speak(utterance);
      }
      next();
      return true;
    }
    return { speak, stop, isSpeaking: () => active };
  }
  function createSegments(onPart) {
    let buffer = '',
      count = 0,
      total = 0,
      ended = false;
    function flush(final) {
      while (buffer.trim()) {
        buffer = buffer.trimStart();
        const limit = count ? 220 : 120,
          min = 32;
        let end = 0;
        const boundaries = /[.!?]["'”’)]*(?=\s)|\n/g;
        let match;
        while ((match = boundaries.exec(buffer))) {
          const at = match.index + match[0].length;
          if (at >= min && at <= limit) {
            end = at;
            break;
          }
          if (at > limit) break;
        }
        if (!end && buffer.length >= limit) {
          const prefix = buffer.slice(0, limit),
            clause = Math.max(
              prefix.lastIndexOf(', '),
              prefix.lastIndexOf('; '),
              prefix.lastIndexOf(': '),
            ),
            space = buffer.lastIndexOf(' ', limit);
          end = clause >= min ? clause + 1 : space >= min ? space : limit;
        }
        if (!end) {
          if (!final) return;
          end = buffer.length;
        }
        const text = speechText(buffer.slice(0, end))
          .replace(/\[\d+(?:[,–-]\d+)*\]/g, '')
          .trim();
        buffer = buffer.slice(end);
        if (text) {
          count++;
          onPart(text);
        }
      }
    }
    return {
      append(text) {
        if (ended || total >= 16000) return;
        const part = String(text).slice(0, 16000 - total);
        total += part.length;
        buffer += part;
        flush(false);
      },
      end() {
        if (ended) return;
        ended = true;
        flush(true);
      },
    };
  }
  function createLocalSpeech({
    getSettings = () => ({}),
    onState = () => {},
    visible = () => true,
    fetchAudio = root.fetch?.bind(root),
    AudioContext = root.AudioContext || root.webkitAudioContext,
  } = {}) {
    let generation = 0,
      active = false,
      controller = null,
      context = null,
      source = null,
      endPlayback = null,
      wakeInput = null;
    function unlock() {
      try {
        if (!context && AudioContext) context = new AudioContext();
        context?.resume()?.catch(() => {});
      } catch {}
      return context;
    }
    function stop() {
      generation++;
      active = false;
      controller?.abort();
      controller = null;
      wakeInput?.();
      wakeInput = null;
      if (source) {
        source.onended = null;
        try {
          source.stop();
        } catch {}
        source.disconnect();
        source = null;
      }
      endPlayback?.();
      endPlayback = null;
      onState('stopped');
    }
    function beginStream({ enabled = true } = {}) {
      stop();
      const empty = { append() {}, end() {} };
      if (!enabled || !visible()) return empty;
      const audio = unlock();
      if (!audio || !fetchAudio) {
        onState('This browser cannot play Stella’s neural voice.');
        return empty;
      }
      const current = generation,
        settings = { ...getSettings() },
        abort = new AbortController(),
        queue = [];
      let ended = false,
        failed = false;
      controller = abort;
      active = true;
      const valid = () => current === generation && !abort.signal.aborted && visible() && !failed;
      const load = async (text) => {
        try {
          const r = await fetchAudio('/api/stella/speech', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              text,
              voice: settings.voice || 'af_heart',
              speed: Math.min(1.4, Math.max(0.7, Number(settings.rate) || 1)),
            }),
            signal: abort.signal,
          });
          if (!r.ok) {
            const d = await r.json();
            throw Error(d.error || 'Local voice is unavailable.');
          }
          const bytes = await r.arrayBuffer();
          if (!valid()) return {};
          return { buffer: await audio.decodeAudioData(bytes) };
        } catch (error) {
          return { error };
        }
      };
      function prefetch() {
        const job = queue[0];
        if (job && !job.promise) job.promise = load(job.text);
      }
      const segments = createSegments((text) => {
        if (!valid()) return;
        queue.push({ text });
        prefetch();
        wakeInput?.();
      });
      (async () => {
        try {
          while (valid()) {
            if (!queue.length) {
              if (ended) break;
              await new Promise((resolve) => {
                const wake = () => {
                  if (wakeInput === wake) wakeInput = null;
                  resolve();
                };
                wakeInput = wake;
              });
              continue;
            }
            const job = queue.shift();
            job.promise ||= load(job.text);
            prefetch();
            if (!source) onState('preparing');
            const { buffer, error } = await job.promise;
            if (!valid()) return;
            if (error) throw error;
            if (!buffer) break;
            if (audio.state !== 'running') {
              await audio.resume();
              if (audio.state !== 'running')
                throw Error('Tap Preview voice to enable audio in this browser.');
            }
            if (!valid()) return;
            await new Promise((resolve) => {
              const node = audio.createBufferSource(),
                gain = audio.createGain();
              source = node;
              node.buffer = buffer;
              gain.gain.value = Math.min(
                1,
                Math.max(0, Number.isFinite(Number(settings.volume)) ? Number(settings.volume) : 1),
              );
              node.connect(gain);
              gain.connect(audio.destination);
              const done = () => {
                node.disconnect();
                gain.disconnect();
                if (source === node) source = null;
                if (endPlayback === done) endPlayback = null;
                resolve();
              };
              endPlayback = done;
              node.onended = done;
              onState('speaking');
              node.start();
            });
          }
          if (valid()) {
            active = false;
            controller = null;
            onState('finished');
          }
        } catch (error) {
          if (!valid()) return;
          failed = true;
          abort.abort();
          active = false;
          controller = null;
          onState(error.message + ' The written reply is still available.');
        }
      })();
      return {
        append: (text) => {
          if (valid() && !ended) segments.append(text);
        },
        end() {
          if (!valid() || ended) return;
          segments.end();
          ended = true;
          wakeInput?.();
        },
      };
    }
    function speak(text, { enabled = true } = {}) {
      if (!speechText(text) || !enabled || !visible()) {
        stop();
        return false;
      }
      const stream = beginStream({ enabled });
      stream.append(text);
      stream.end();
      return active;
    }
    return { speak, beginStream, stop, unlock, isSpeaking: () => active };
  }
  if (typeof module !== 'undefined')
    module.exports = { createSpeech, createLocalSpeech, createSegments, chunks, speechText };
  else {
    root.createStellaSpeech = createLocalSpeech;
    root.createStellaSystemSpeech = createSpeech;
  }
})(typeof window === 'undefined' ? globalThis : window);
