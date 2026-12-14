(function (root) {
  const normalize = (s) =>
    String(s)
      .toLowerCase()
      .normalize('NFKD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-z0-9]+/g, ' ')
      .trim();
  const musicWords = /\b(?:apple music|music|songs?|tracks?|playlist|album|artist|tunes)\b/i;
  const outputSuffix =
    /\s+(?:on|through|from|over|using)\s+(?:(?:the|my)\s+)?(?:(?:stella(?:['’]s)?|raspberry pi|pi|bluetooth)\s+)*(?:speakers?|stereo)$/i;
  const speakerSubject =
    /^(?:(?:the|my|stella['’]s)\s+)?(?:(?:bluetooth)\s+)*(?:speakers?|stereo)$/i;
  function repairAlsoLeadIn(text) {
    if (
      /\b(?:don['’]?t|do not|never|if|unless|except|instead of|how|why|hypothetically)\b/i.test(
        text,
      )
    )
      return text;
    // Repair a known transcription error only before a recognizable command with an object.
    return text.replace(
      /^(\s*(?:(?:hey\s+)?stella\b[,!:.?\s]*)?)(?:and\s+)?(?:aso|al\s+so|all\s+so|a(?=\s+shuffle\s+\S))\b[,!:.\s]+(?=(?:add|change|enable|disable|launch|lower|make|mute|open|pause|play|power|put on|queue|raise|resume|run|search|set|shuffle|skip|start|stop|switch|turn|unmute|wake)\s+\S)/i,
      '$1',
    );
  }
  function cleanRequest(text) {
    let s = repairAlsoLeadIn(text).trim();
    for (let i = 0; i < 8; i++) {
      const next = s
        .replace(/^(?:(?:hey|hi|hello|yo)\s+)?stella\b[,!:.?\s]*/i, '')
        .replace(/^(?:and also|also|yo|hey|okay|ok|alright|and)\b[,!:.?\s]+/i, '')
        .replace(
          /^(?:(?:can|could|would|will) you(?: please)?(?: also)?|i (?:want|need) you to|i(?:['’]d| would) like you to|please)\s+/i,
          '',
        )
        .trim();
      if (next === s) break;
      s = next;
    }
    return s
      .replace(/^((?:stop|pause|resume) (?:the )?music)(?:[.!?,\s]+\1)+[.!?,]*$/i, '$1')
      .replace(/\s+please[.!?]*$/i, '')
      .replace(/[.!?,]+$/, '')
      .trim();
  }
  function isDeferredMusicRequest(text) {
    if (typeof text !== 'string' || text.length > 1500) return false;
    return /^(?:start|resume|continue|play) (?:the |my )?music after (?:this|the current) (?:song|track)(?: (?:ends|finishes|is over))?$/i.test(
      cleanRequest(text),
    );
  }
  function excluded(s) {
    return (
      /\b(?:don['’]?t|do not|never|except|instead of|if|when|after|before|then|youtube|videos?|xbox|tvs?|televisions?|screens?|hdmi|game|recommended|recommendations)\b/i.test(
        s,
      ) ||
      /^(?:how|why|explain|tell|imagine|suppose|remember|forget|i said|i asked)\b/i.test(s) ||
      /\b(?:and|also)\s+(?:then\s+)?(?:play|pause|stop|open|turn|set|queue|skip|shuffle|resume|tell|explain|what|why|how|search|look)\b/i.test(
        s,
      )
    );
  }
  function musicTarget(s) {
    return (
      /^(?:(?:turn|set)\s+)?shuffle(?:\s+|$)/i.test(s) ||
      musicWords.test(s) ||
      outputSuffix.test(s) ||
      (/^(?:pause|stop|resume|unpause|continue|start|play|mute|unmute|turn|make|lower|raise|set|shuffle)\s+/i.test(
        s,
      ) &&
        /\b(?:speakers?|stereo)\b/i.test(s))
    );
  }
  function isMusicControlRequest(text) {
    if (typeof text !== 'string' || text.length > 1500) return false;
    const s = cleanRequest(text);
    return (
      isDeferredMusicRequest(text) ||
      (!excluded(s) &&
        musicTarget(s) &&
        /^(?:play|put on|queue|add|pause|stop|resume|unpause|continue|start|skip|next|previous|go back|shuffle|turn|make|set|lower|raise|mute|unmute|change)\b/i.test(
          s,
        ))
    );
  }
  // Deliberately exclude other devices and questions. A model may resolve a bare
  // artist/title request, but cannot turn a question or negated request into playback.
  function parseMusicRequest(text, { allowBare = false } = {}) {
    if (typeof text !== 'string' || text.length > 1500) return null;
    let s = cleanRequest(text);
    const songEnd = '(?:this|the current) (?:song|track)(?: (?:ends|finishes|is over))?';
    if (new RegExp('^(?:turn|switch) off (?:the |my )?music after ' + songEnd + '$', 'i').test(s))
      return { action: 'stopAfterCurrent' };
    if (
      new RegExp(
        '^(?:(?:(?:turn|switch) (?:the |my )?(?:music|speakers) off|stop(?: playing)?(?: the| my)?(?: music| playback)?) after ' +
          songEnd +
          '|after ' +
          songEnd +
          '[ ,]+(?:(?:turn|switch) (?:the |my )?music off|stop(?: the| my)? music)|let (?:this|the current) (?:song|track) finish(?: and| then)? (?:stop|turn off)(?: the| my)? music)$',
        'i',
      ).test(s)
    )
      return { action: 'stopAfterCurrent' };
    if (
      /^(?:cancel (?:the )?(?:music (?:stop|sleep) timer|stop(?:ping)? after (?:this|the current) (?:song|track))|keep (?:the |my )?music playing after (?:this|the current) (?:song|track))$/i.test(
        s,
      )
    )
      return { action: 'cancelStopAfterCurrent' };
    if (excluded(s)) return null;
    const explicit = musicTarget(s);
    if (!explicit && !allowBare) return null;
    const outputNamed = outputSuffix.test(s);
    s = s.replace(outputSuffix, '').trim();
    s = s.replace(/^(stop|pause) playing (?:the |my )?(music|songs?|tracks?|tunes)$/i, '$1 $2');
    if (
      /^(?:what(?:['’]s| is) (?:playing|(?:music|song|track) playing)|what (?:music|song|track) is playing)(?: (?:right )?now)?$/i.test(
        s,
      )
    )
      return { action: 'status' };
    if (
      /^(?:what(?:['’]s| is) (?:song |music |track )?playing(?: (?:on |in )?apple music)?|(?:show|read)(?: me)? (?:the |my )?(?:music |apple music )?queue|music status)$/i.test(
        s,
      )
    )
      return { action: 'status' };
    s = s.replace(/\s+(?:on|using|from|in) apple music$/i, '').trim();
    const subject = '(?:(?:the |my |some )?(?:apple music|music|tunes)(?: playback)?)';
    if (new RegExp('^(pause|stop|resume|play)(?: ' + subject + ')?$', 'i').test(s)) {
      const verb = s.split(' ')[0].toLowerCase();
      return { action: verb === 'play' ? 'resume' : verb };
    }
    let transport = /^(pause|stop|resume|unpause|continue|start|play)\s+(.+)$/i.exec(s);
    if (transport) {
      let target = transport[2]
        .replace(/^(?:(?:the|my|this|that|some|current)\s+)+/i, '')
        .replace(/^currently playing\s+/i, '')
        .replace(
          /\s+(?:(?:that['’]s|that is|which is)\s+)?(?:currently\s+)?playing(?:\s+(?:right\s+)?now)?$/i,
          '',
        )
        .replace(/\s+(?:right now|now|for me)$/i, '')
        .trim();
      if (
        /^(?:apple music|music|song|track|playlist|tunes|music playback)$/i.test(target) ||
        speakerSubject.test(target) ||
        (outputNamed &&
          /^(?:what['’]s|what is|whatever['’]s|whatever is) playing$/i.test(transport[2]))
      )
        return {
          action: ['pause', 'stop'].includes(transport[1].toLowerCase())
            ? transport[1].toLowerCase()
            : 'resume',
        };
    }
    if (
      new RegExp(
        '^(?:turn|switch) (?:' + subject + '|(?:the |my )?(?:speakers|stereo)) (on|off)$',
        'i',
      ).test(s)
    )
      return { action: /\boff$/i.test(s) ? 'stop' : 'resume' };
    if (new RegExp('^(?:turn|switch) (on|off) ' + subject + '$', 'i').test(s))
      return { action: /\b(?:off)\b/i.test(s) ? 'stop' : 'resume' };
    if (
      /^(?:put on|start|continue|unpause) (?:the |my |some )?(?:music|apple music|tunes)$/i.test(s)
    )
      return { action: 'resume' };
    if (/^(?:mute|unmute) (?:the |my )?(?:music|apple music|speakers|stereo)$/i.test(s))
      return { action: 'volume', value: /^unmute/i.test(s) ? 100 : 0 };
    if (/^shuffle (?:the |my |this )?(?:music|playlist|songs|tracks)$/i.test(s))
      return { action: 'resume', shuffle: true };
    if (/^shuffle (?:the |my |this )?(?:music|playlist|songs|tracks) (?:on|off)$/i.test(s))
      return { action: 'shuffle', enabled: !/\boff$/i.test(s) };
    if (
      /^(?:skip|next)(?: (?:(?:the|this|current) )*(?:song|track))?$|^(?:play |skip to |go to )?(?:the )?next (?:song|track)$/i.test(
        s,
      )
    )
      return { action: 'next' };
    if (
      /^(?:previous|go back)(?: (?:a |one |the )?(?:song|track))?$|^(?:play |go back to |go to )?(?:the )?previous (?:song|track)$/i.test(
        s,
      )
    )
      return { action: 'previous' };
    if (
      /^(?:(?:turn|set) )?shuffle(?: music)?(?: on| off)?$/i.test(s) ||
      /^(?:turn|set) (?:music )?shuffle (?:on|off)$/i.test(s)
    )
      return { action: 'shuffle', enabled: !/\boff$/i.test(s) };
    let m =
      /^(?:set |turn |lower |raise )?(?:the )?(?:music|apple music|speakers|stereo)(?: volume)?(?: down| up)? (?:to )?(\d{1,3})(?:\s*(?:%|percent))?$/i.exec(
        s,
      ) || /^set (?:the )?(?:music|apple music) volume to (\d{1,3})(?:\s*(?:%|percent))?$/i.exec(s);
    if (m) return { action: 'volume', value: Number(m[1]) };
    if (
      /^(?:turn|make) (?:the )?(?:music|speakers|stereo) (?:down|quieter)(?: a little)?$|^lower (?:the )?music(?: volume)?$/i.test(
        s,
      )
    )
      return { action: 'volumeAdjust', value: -5 };
    if (
      /^(?:turn|make) (?:the )?(?:music|speakers|stereo) (?:up|louder)(?: a little)?$|^raise (?:the )?music(?: volume)?$/i.test(
        s,
      )
    )
      return { action: 'volumeAdjust', value: 5 };
    m = /^(play|put on|queue|add|shuffle)\s+(.+)$/i.exec(s);
    if (!m) return null;
    const prefixShuffle =
      /^(?:play|put on)$/i.test(m[1]) &&
      (/^shuffle\s+(?=(?:(?:the|my|some|a)\s+)?(?:playlist|album|artist|songs|tracks|music)\b)/i.test(
        m[2],
      ) ||
        /^shuffle\s+.+\s+(?:playlist|album)$/i.test(m[2]));
    const shuffled =
      m[1].toLowerCase() === 'shuffle' ||
      prefixShuffle ||
      /\s+(?:on shuffle|in shuffle mode|shuffled)$/i.test(m[2]);
    let query = (prefixShuffle ? m[2].replace(/^shuffle\s+/i, '') : m[2])
        .replace(/\s+(?:on shuffle|in shuffle mode|shuffled)$/i, '')
        .replace(/\s+(?:to (?:the |my )?(?:music )?queue|next)$/i, '')
        .trim(),
      type = m[1].toLowerCase() === 'shuffle' ? 'playlist' : 'auto';
    const trailing = /^(?:my |the )?(.+) (playlist|album)$/i.exec(query);
    if (trailing) query = trailing[2] + ' ' + trailing[1];
    const artistSongs = /^(?:(?:the|my|some)\s+)?(?:songs|tracks|music) (?:by|from) (.+)$/i.exec(
      query,
    );
    const typed =
      /^(?:(?:the|my|some|a)\s+)?(playlist|album|artist|song|songs|track|tracks|music)(?:\s+(?:called|named|by|from))?\s+(.+)$/i.exec(
        query,
      );
    if (artistSongs) {
      type = 'artist';
      query = artistSongs[1];
    } else if (typed) {
      type =
        { songs: 'artist', music: 'artist', song: 'track', tracks: 'track' }[
          typed[1].toLowerCase()
        ] || typed[1].toLowerCase();
      query = typed[2];
    } else if (/^some\s+/i.test(query)) {
      type = 'artist';
      query = query.replace(/^some\s+/i, '');
    } else if (!explicit && !allowBare) return null;
    query = query.replace(/^["“]|["”]$/g, '').trim();
    if (!query || query.length > 300) return null;
    return {
      action: m[1].toLowerCase() === 'queue' || m[1].toLowerCase() === 'add' ? 'enqueue' : 'play',
      query,
      mediaType: type,
      ...(shuffled ? { shuffle: true } : {}),
    };
  }
  const api = {
    parseMusicRequest,
    isMusicControlRequest,
    isDeferredMusicRequest,
    normalize,
    repairAlsoLeadIn,
  };
  if (typeof module !== 'undefined') module.exports = api;
  else root.StellaMusicCommands = api;
})(typeof window === 'undefined' ? globalThis : window);
