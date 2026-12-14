(function (root) {
  function createVoiceContext({ parse, now = Date.now, ttl = 300000 } = {}) {
    let last = null,
      youtubeTarget = null;
    const musicParse = (text) =>
      typeof module !== 'undefined'
        ? require('./music-commands.js').parseMusicRequest(text)
        : root.StellaMusicCommands?.parseMusicRequest(text);
    const explicit = (s) => /\b(top|upper|bottom|lower|both|all)\b/i.test(s);
    function current() {
      if (last && now() - last.at > ttl) {
        last = null;
        youtubeTarget = null;
      }
      return last ? { ...last } : null;
    }
    function followup(text) {
      const s = String(text)
        .toLowerCase()
        .replace(/[.!?,]/g, '')
        .replace(/^(?:hey )?stella\s*/, '')
        .replace(/^(?:(?:can|could|would) you(?: please)?|please)\s+/, '')
        .replace(/\s+please$/, '')
        .trim();
      const recent = current();
      if (
        youtubeTarget &&
        recent?.device === 'tv' &&
        recent.tv === youtubeTarget &&
        !/\b(?:you\s*tube|web|internet|google|browser|do not|don't|dont|never|except)\b/.test(s) &&
        !/\b(?:on|to|for)\s+(?:the\s+)?(?:top|upper|bottom|lower|both|all)\b/.test(s) &&
        /^(?:search(?: for)?|look for|find|show(?: me)? (?:search )?results for)\s+/.test(s)
      )
        return parse(text + ' on YouTube', recent.tv);
      if (
        /\b(top|upper|bottom|lower|both|all|xbox|music|song|track|tv|television|screen|and|then|except|never|dont|don't|do not)\b/.test(
          s,
        )
      )
        return null;
      const contextual =
        recent?.device === 'music'
          ? s.replace(
              /\b(?:what['’]s|what is|whatever['’]s|whatever is) playing(?: right now)?\b/g,
              'it',
            )
          : s;
      const bare = contextual
        .replace(/\b(?:it|that|this one|the playback)\b/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
      if (
        !/^(?:pause|resume|play|stop|mute|next|skip|previous|(?:turn|make)(?: volume| sound)? (?:down|up|quieter|louder)(?: a (?:little|bit))?|volume (?:up|down)|set(?: volume)?(?: to)? \d{1,3}|quieter|louder)$/.test(
          bare,
        )
      )
        return null;
      const target = current();
      if (!target) {
        if (/\b(it|that|this one)\b/.test(s)) {
          const e = Error('Which device do you mean: music, top TV, bottom TV, or Xbox?');
          e.clarification = true;
          throw e;
        }
        return null;
      }
      if (target.device === 'ambiguous') {
        const e = Error(
          'The last request involved more than one device. Do you mean music, top TV, bottom TV, or Xbox?',
        );
        e.clarification = true;
        throw e;
      }
      if (target.device !== 'music') return null;
      let request = bare.replace(/\ba bit\b/g, 'a little');
      if (/^(pause|resume|play|stop)$/.test(bare)) request = bare + ' music';
      else if (/^(next|skip|previous)$/.test(bare)) request = bare + ' song';
      else if (bare === 'mute') request = 'set music volume to 0';
      else if (/^set\b/.test(bare)) request = 'set music volume to ' + /\d+$/.exec(bare)[0];
      else
        request = bare
          .replace(/\ba bit\b/g, 'a little')
          .replace(/^(turn|make)(?: volume| sound)? /, '$1 music ')
          .replace(/^volume (up|down)$/, 'turn music $1')
          .replace(/^quieter$/, 'turn music down')
          .replace(/^louder$/, 'turn music up');
      if (!musicParse(request)) return null;
      return { tv: 'music', device: 'music', action: 'musicRequest', request };
    }
    function resolve(text, defaultTv) {
      if (musicParse(text))
        return { tv: 'music', device: 'music', action: 'musicRequest', request: text };
      const next = followup(text);
      if (next) return next;
      const s = String(text)
          .toLowerCase()
          .replace(/[^a-z0-9 ]/g, ' ')
          .replace(/\s+/g, ' ')
          .trim()
          .replace(/^(?:hey )?stella\b\s*/, ''),
        context = current();
      if (/\b(don t|dont|do not|never|except|and|then)\b/.test(s)) return parse(text, defaultTv);
      const pronoun = /\b(it|that|this one)\b/.test(s),
        targeted = explicit(s);
      if (pronoun && !targeted && !context) {
        const e = Error('Which device do you mean: top TV, bottom TV, or Xbox, or music?');
        e.clarification = true;
        throw e;
      }
      const tv = targeted
        ? /\b(both|all)\b/.test(s)
          ? 'both'
          : /\b(top|upper)\b/.test(s)
            ? 'top'
            : 'bottom'
        : context?.tv || defaultTv;
      const clean = s
        .replace(/^(?:hey )?(?:command center|chat) /, '')
        .replace(
          /\b(?:it|that|this one|please|the|top|upper|bottom|lower|both|all|tv|tvs|screen|screens|on|to|for|my)\b/g,
          ' ',
        )
        .replace(/\s+/g, ' ')
        .trim();
      if (
        /^(?:turn|make)(?: volume| sound)? (?:down|quieter|lower)(?: a (?:little|bit))?$/.test(
          clean,
        ) ||
        /^(?:a little )?quieter$/.test(clean)
      )
        return { tv, action: 'volumeAdjust', value: /\b(little|bit)\b/.test(clean) ? -3 : -1 };
      if (
        /^(?:turn|make)(?: volume| sound)? (?:up|louder|higher)(?: a (?:little|bit))?$/.test(
          clean,
        ) ||
        /^(?:a little )?louder$/.test(clean)
      )
        return { tv, action: 'volumeAdjust', value: /\b(little|bit)\b/.test(clean) ? 3 : 1 };
      if (/^(?:pause|resume|play)(?: playback| video)?$/.test(clean)) {
        const action = clean.startsWith('pause') ? 'pause' : 'play';
        return {
          tv: !targeted && context?.device === 'xbox' ? 'bottom' : tv,
          action:
            !targeted && context?.device === 'xbox'
              ? action === 'pause'
                ? 'xboxPause'
                : 'xboxPlay'
              : action,
        };
      }
      if (pronoun) {
        const e = Error(
          'Try “pause it,” “resume it,” or “turn it down a little,” or name the device.',
        );
        e.clarification = true;
        throw e;
      }
      return parse(text, targeted ? defaultTv : context?.tv || defaultTv);
    }
    function remember(request, data) {
      const results = data?.results;
      if (!Array.isArray(results) || !results.length || results.some((r) => !r.ok) || data.canceled)
        return;
      if (results.every((r) => r.tv === 'music')) {
        last = { tv: null, device: 'music', at: now() };
        youtubeTarget = null;
        return;
      }
      const targets = [...new Set(results.map((r) => r.tv))];
      if (targets.includes('music')) {
        last = { tv: null, device: 'ambiguous', at: now() };
        youtubeTarget = null;
        return;
      }
      if (targets.some((t) => !['top', 'bottom'].includes(t))) return;
      if (
        request?.action === 'routineRun' ||
        request?.action === 'nightMode' ||
        data.plan?.steps?.some((s) => s.action === 'routineRun')
      ) {
        last = null;
        youtubeTarget = null;
        return;
      }
      const action = results.at(-1)?.action || request?.action;
      if (!action) return;
      const types = new Set(results.map((r) => (r.action?.startsWith('xbox') ? 'xbox' : 'tv')));
      last =
        types.size > 1
          ? { tv: null, device: 'ambiguous', at: now() }
          : {
              tv: targets.length === 2 ? 'both' : targets[0],
              device: action.startsWith('xbox') ? 'xbox' : 'tv',
              at: now(),
            };
      youtubeTarget = results.every((r) =>
        [
          'youtube',
          'youtubeSearch',
          'video',
          'videoSearch',
          'recommendedHome',
          'recommendedPlay',
          'savedRandom',
          'savedSave',
          'qualityMax',
        ].includes(r.action),
      )
        ? last.tv
        : null;
    }
    function seed(target) {
      if (current() || !target) return;
      const at = Number.isFinite(target.at) ? Math.min(now(), target.at) : now();
      if (now() - at > ttl) return;
      if (['music', 'ambiguous'].includes(target.device))
        last = { tv: null, device: target.device, at };
      else if (
        ['tv', 'xbox'].includes(target.device) &&
        ['top', 'bottom', 'both'].includes(target.tv)
      )
        last = { tv: target.tv, device: target.device, at };
    }
    return {
      resolve,
      followup,
      remember,
      current,
      seed,
      clear() {
        last = null;
        youtubeTarget = null;
      },
    };
  }
  if (typeof module !== 'undefined') module.exports = { createVoiceContext };
  else root.createVoiceContext = createVoiceContext;
})(typeof window === 'undefined' ? globalThis : window);
