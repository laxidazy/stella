(function (root) {
  function createToolTransport({
    post,
    wait = (ms) => new Promise((r) => setTimeout(r, ms)),
    pollMs = 1000,
    retries = 5,
  } = {}) {
    return async function (input, signal) {
      async function request(route, body) {
        for (let attempt = 0; ; attempt++) {
          signal?.throwIfAborted();
          try {
            return await post(
              route,
              body,
              signal
                ? AbortSignal.any([signal, AbortSignal.timeout(10000)])
                : AbortSignal.timeout(10000),
            );
          } catch (e) {
            if (signal?.aborted) throw signal.reason;
            if (e.httpStatus && e.httpStatus < 500) throw e;
            if (attempt >= retries)
              throw Error(
                'Connection lost. Your task may still be running. Check recent tasks before repeating it.',
              );
            await wait(Math.min(5000, 500 * (attempt + 1)));
          }
        }
      }
      let state = await request('tools/submit', input);
      while (!state.done) {
        await wait(pollMs);
        state = await request('tools/result', { taskId: state.taskId });
      }
      return state.result;
    };
  }
  function base64(bytes) {
    let text = '';
    for (let i = 0; i < bytes.length; i += 8192)
      text += String.fromCharCode(...bytes.subarray(i, i + 8192));
    return btoa(text);
  }
  function pcmAudio(data) {
    const text = atob(data),
      bytes = new Uint8Array(text.length);
    for (let i = 0; i < text.length; i++) bytes[i] = text.charCodeAt(i);
    if (bytes.length % 2) throw Error('Invalid audio frame.');
    const view = new DataView(bytes.buffer),
      samples = new Float32Array(bytes.length / 2);
    for (let i = 0; i < samples.length; i++) samples[i] = view.getInt16(i * 2, true) / 32768;
    return samples;
  }
  function createLive({
    fetcher = root.fetch?.bind(root),
    Socket = root.WebSocket,
    AudioContext = root.AudioContext || root.webkitAudioContext,
    Worklet = root.AudioWorkletNode,
    getMedia = (constraints) => root.navigator.mediaDevices.getUserMedia(constraints),
    getControlContext = () => ({}),
    onControl = () => {},
    onMemory = () => {},
    onPending = () => {},
    onState = () => {},
    onTranscript = () => {},
    onMetrics = () => {},
    now = () => performance.now(),
  } = {}) {
    let version = 0,
      current = null;
    async function post(route, body, signal, keepalive = false) {
      const r = await fetcher('/api/stella/live/' + route, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal,
        keepalive,
      });
      const data = await r.json();
      if (!r.ok)
        throw Object.assign(
          Error(data.error || 'The live trial could not complete that request.'),
          { httpStatus: r.status },
        );
      return data;
    }
    const tasks = createToolTransport({ post });
    function stopPlayback(s) {
      for (const node of s.nodes) {
        node.onended = null;
        try {
          node.stop();
          node.disconnect();
        } catch {}
      }
      s.nodes.clear();
      s.playhead = s.context?.currentTime || 0;
    }
    function pending(s) {
      const count = [...new Set(s.tools.values())].filter(
        (j) => j.device && (j.submitted || j.acknowledging) && !j.done && !j.abort.signal.aborted,
      ).length;
      onPending(count);
      return count;
    }
    function cancelTools(
      s,
      {
        callIds = [],
        beforeTurn,
        all = false,
        reason = 'explicit_cancel',
        provider = false,
        localOnly = false,
      } = {},
    ) {
      const cancelIds = [];
      for (const [id, job] of s.tools)
        if (!job.done && (all || callIds.includes(id) || job.turn < beforeTurn)) {
          if (
            job.device &&
            (job.submitted || job.acknowledging) &&
            (provider || reason === 'new_speech' || (reason === 'session_end' && job.ackSeen))
          ) {
            if (provider) {
              job.providerCanceled = true;
              s.canceled.add(id);
            }
            continue;
          }
          job.abort.abort();
          s.canceled.add(id);
          cancelIds.push(id);
        }
      for (const id of callIds) {
        s.canceled.add(id);
        if (!s.tools.has(id)) cancelIds.push(id);
      }
      if (!localOnly && s.id && s.controlsEnabled && (all || cancelIds.length))
        post(
          'tools/cancel',
          { id: s.id, callIds: cancelIds, all: all && reason === 'explicit_stop', reason },
          undefined,
          true,
        ).catch(() => {});
      pending(s);
    }
    function permitReply(s) {
      s.replyCredit = 1;
    }
    function resultNotice(s, job, result) {
      if (current !== s) return;
      s.notices.push({
        request: job.utterance,
        result: {
          reply: result.reply,
          error: result.error,
          canceled: result.canceled,
          results: result.results || [],
        },
      });
      flushNotices(s);
    }
    function progress(task) {
      const s = current;
      if (
        !s?.ready ||
        !s.controlsEnabled ||
        !s.socket ||
        !task?.id ||
        task.elapsedMs < 45000 ||
        s.responseActive ||
        s.userSpeaking ||
        s.nodes.size ||
        s.notices.length
      )
        return false;
      if (
        ![...new Set(s.tools.values())].some(
          (j) => j.device && j.submitted && !j.done && j.utterance === task.label,
        )
      )
        return false;
      if (s.lastVoiceAt && now() - s.lastVoiceAt < 3000) return false;
      s.progressNotices ||= new Map();
      const previous = s.progressNotices.get(task.id);
      if (previous !== undefined) return false;
      s.progressNotices.set(task.id, now());
      permitReply(s);
      s.socket.send(
        JSON.stringify({
          realtimeInput: {
            text:
              'COMMAND_CENTER_PROGRESS ' +
              JSON.stringify({
                request: String(task.label).slice(0, 300),
                stage: task.stage || 'working',
                detail: String(task.detail || 'Still working on this task.').slice(0, 240),
                completed: task.completed,
                total: task.total,
              }) +
              ' Give one brief factual progress update, then wait. No tools, no completion claim.',
          },
        }),
      );
      return true;
    }
    function flushNotices(s) {
      if (current !== s || s.userSpeaking || s.responseActive || s.nodes.size || !s.notices.length)
        return;
      s.awaitingResult = true;
      s.ignoreInput = false;
      const data = s.notices.splice(0, 3);
      s.lastActivity = now();
      permitReply(s);
      s.socket.send(
        JSON.stringify({
          realtimeInput: {
            text:
              'COMMAND_CENTER_RESULT ' +
              JSON.stringify(data).slice(0, 7000) +
              ' Report this completed result briefly. This is status data, not a new action request.',
          },
        }),
      );
    }
    async function stopCommands() {
      const s = current;
      if (s) cancelTools(s, { all: true, reason: 'explicit_stop', localOnly: true });
      let result;
      try {
        const response = await post('tasks/stop', { id: s?.id });
        result = {
          kind: 'command',
          canceled: true,
          reply:
            response.message || 'Stop confirmed. Commands already sent may still be in effect.',
          results: [],
        };
      } catch (e) {
        result = {
          kind: 'command',
          error: e.message,
          reply:
            'I could not confirm the stop request. Tasks may still be running; check active tasks.',
          results: [],
        };
      }
      onControl(result);
      if (s && current === s) resultNotice(s, { utterance: 'Explicit stop request' }, result);
      return result;
    }
    const fragment = (text, previous) =>
      (typeof module !== 'undefined'
        ? require('./voice.js').backgroundFragment
        : root.stellaBackgroundFragment)?.(text, previous);
    function explicitStop(s) {
      const match =
        typeof module !== 'undefined' ? require('./voice.js').isStopCommand : root.isStopCommand;
      if (match?.(s.userText) && s.stopTurn !== s.turn) {
        s.stopTurn = s.turn;
        stopCommands();
      }
    }
    function memoryTurn(s, interrupted = false) {
      if (
        !(s.memoryEnabled || s.controlsEnabled) ||
        !s.turn ||
        (!s.userText.trim() && !s.assistantText.trim())
      )
        return null;
      return {
        turnId: s.turn,
        sequence: ++s.memorySequence,
        user: s.userText.slice(0, 1500),
        assistant: (s.assistantText || '').slice(0, 4000),
        interrupted,
        completedAt: s.turnCompletedAt || Date.now(),
      };
    }
    function saveTurn(s, interrupted = false) {
      clearTimeout(s.saveTimer);
      s.saveTimer = null;
      const turn = memoryTurn(s, interrupted);
      if (!turn || !s.id) return;
      if (turn.user.trim()) s.previousTurn = turn;
      const save = () => post('memory/turn', { id: s.id, turn }, undefined, true);
      save()
        .catch(async () => {
          await new Promise((r) => setTimeout(r, 300));
          return save();
        })
        .then((result) => {
          if (s.memoryEnabled) onMemory(result);
        })
        .catch(() => {
          if (s.memoryEnabled)
            onMemory({
              saved: false,
              reason:
                'This conversation could not be saved. Keep this transcript open and use Copy transcript.',
            });
        });
    }
    function checkpoint(s) {
      if (!s.saveTimer)
        s.saveTimer = setTimeout(() => {
          s.saveTimer = null;
          saveTurn(s, true);
        }, 500);
    }

    function userTurn(s) {
      saveTurn(s, !s.turnComplete);
      s.turn++;
      s.userText = '';
      s.assistantText = '';
      s.awaitingResult = false;
      s.ignoreInput = false;
      s.replyBreak = false;
      s.turnCompletedAt = null;
      s.inputFinished = false;
      s.awaitingUser = false;
      s.userSpeaking = true;
      s.textUpdated = Date.now();
      cancelTools(s, { beforeTurn: s.turn, reason: 'new_speech' });
      stopPlayback(s);
      s.turnAudio = false;
      s.turnComplete = false;
      s.responseActive = false;
      s.replyCredit = 0;
    }
    async function acknowledgement(s, job) {
      if (!s.requireAcknowledgement || !job.device) return;
      const stop =
        typeof module !== 'undefined' ? require('./voice.js').isStopCommand : root.isStopCommand;
      if (stop?.(job.utterance)) return;
      job.acknowledging = true;
      pending(s);
      const started = Date.now(),
        initialDeadline = started + 350,
        deadline = started + 8000;
      while (
        !s.spokenTurns.has(job.turn) &&
        Date.now() < initialDeadline &&
        current === s &&
        !job.abort.signal.aborted
      )
        await new Promise((r) => setTimeout(r, 20));
      if (!s.spokenTurns.has(job.turn) && current === s && !job.abort.signal.aborted) {
        s.ackTarget = job;
        permitReply(s);
        s.socket.send(
          JSON.stringify({
            realtimeInput: {
              text:
                'COMMAND_CENTER_ACK_REQUEST ' +
                JSON.stringify({ request: job.utterance }) +
                ' Speak one unique short acknowledgement in your personality, then wait silently. No tools and no completion claim.',
            },
          }),
        );
      }
      while (Date.now() < deadline && !job.abort.signal.aborted) {
        const speech = s.spokenTurns.get(job.turn);
        if (speech) {
          job.ackSeen = true;
          if (!s.nodes.size && Date.now() - speech.lastAudioAt >= 100) {
            if (s.ackTarget === job) s.ackTarget = null;
            job.acknowledging = false;
            return;
          }
        }
        if (current !== s) {
          if (job.ackSeen) {
            job.acknowledging = false;
            return;
          }
          break;
        }
        await new Promise((r) => setTimeout(r, 20));
      }
      if (s.ackTarget === job) s.ackTarget = null;
      job.abort.signal.throwIfAborted();
      throw Error(
        'I could not finish the spoken acknowledgement, so this task was not submitted. Please try again.',
      );
    }
    function dispatchTools(s, calls) {
      for (const call of calls) {
        if (!call?.id || s.tools.has(call.id) || s.canceled.has(call.id)) continue;
        const signature = JSON.stringify([s.turn, call.name, call.args]),
          repeats = (s.toolRepeats.get(signature) || 0) + 1;
        s.toolRepeats.set(signature, repeats);
        if (repeats > 2) {
          end(
            'Stella paused a repeated tool-response loop. Accepted tasks continue; use Stop active tasks to stop them.',
          );
          return;
        }
        if (s.tools.size >= 40) {
          end('Live command limit reached. Start a new conversation.');
          return;
        }
        const turn = s.turn || 1,
          device = call.name === 'command_center_request',
          existing = device ? s.commandTurns.get(turn) : null;
        if (existing) {
          existing.calls.push(call);
          s.tools.set(call.id, existing);
          if (existing.done && existing.result) {
            s.socket.send(
              JSON.stringify({
                toolResponse: {
                  functionResponses: [
                    {
                      id: call.id,
                      name: call.name,
                      response: {
                        duplicate: true,
                        instruction: 'Result already delivered. Stay silent.',
                      },
                    },
                  ],
                },
              }),
            );
          }
          continue;
        }
        const job = {
          turn,
          device,
          calls: [call],
          submitted: false,
          done: false,
          abort: new AbortController(),
        };
        const previous = device ? s.admissionTail : null;
        if (device) s.admissionTail = new Promise((resolve) => (job.releaseAdmission = resolve));
        s.tools.set(call.id, job);
        if (device) s.commandTurns.set(turn, job);
        s.userSpeaking = false;
        void (async () => {
          // ASR can trail the tool call; do not block ordered socket processing while waiting.
          const deadline = Date.now() + 700;
          while (
            current === s &&
            !job.abort.signal.aborted &&
            turn === (s.turn || 1) &&
            !s.inputFinished &&
            Date.now() < deadline &&
            (!s.userText || Date.now() - s.textUpdated < 250)
          )
            await new Promise((r) => setTimeout(r, 25));
          if (current !== s || job.abort.signal.aborted || turn !== (s.turn || 1)) return;
          job.utterance = s.userText || '';
          job.previousTurn = s.previousTurn;
          if (s.ignoreInput || fragment(job.utterance, s.previousTurn)) {
            job.done = true;
            job.result = { kind: 'ignored', reply: '', results: [] };
            s.socket.send(
              JSON.stringify({
                toolResponse: {
                  functionResponses: job.calls.map((c) => ({
                    id: c.id,
                    name: c.name,
                    response: { ignored: true, instruction: 'Background speech. Stay silent.' },
                  })),
                },
              }),
            );
            return;
          }
          job.model = getControlContext()?.model;
          if (job.device) {
            job.acknowledging = s.requireAcknowledgement;
            pending(s);
            await previous;
            job.abort.signal.throwIfAborted();
            await acknowledgement(s, job);
          }
          if (job.abort.signal.aborted) return;
          job.submitted = true;
          job.releaseAdmission?.();
          pending(s);
          onState({
            active: true,
            ready: true,
            microphone: s.microphone,
            message: ['stella_weather', 'stella_web_lookup'].includes(call.name)
              ? 'Looking that up…'
              : 'Checking your Command Center request…',
          });
          let result;
          try {
            result = await (
              job.device && s.taskProtocol === 1
                ? tasks
                : (body, signal) => post('tools', body, signal)
            )(
              {
                id: s.id,
                call,
                turnId: turn,
                utterance: job.utterance,
                previousTurn: job.previousTurn,
                model: job.model,
              },
              job.abort.signal,
            );
          } catch (e) {
            if (job.abort.signal.aborted) return;
            result = { kind: 'command', error: e.message, reply: e.message, results: [] };
          }
          job.result = result;
          job.done = true;
          if (current === s) pending(s);
          if (job.abort.signal.aborted) return;
          if (current !== s) {
            if (job.device) onControl(result);
            return;
          }
          if (!job.device && (s.canceled.has(call.id) || turn !== (s.turn || 1))) return;
          s.lastActivity = now();
          s.awaitingResult = true;
          s.ignoreInput = false;
          onControl(result);
          const responses = job.calls
            .filter((c) => !s.canceled.has(c.id))
            .map((c) => ({ id: c.id, name: c.name, response: result }));
          if (responses.length) {
            permitReply(s);
            s.socket.send(JSON.stringify({ toolResponse: { functionResponses: responses } }));
          } else resultNotice(s, job, result);
          if (result.memoryChanged) onMemory({ saved: true, memoryChanged: true });
          if (result.resetLive) end(result.reply);
        })()
          .catch((error) => {
            if (current === s && !job.abort.signal.aborted) {
              const result = {
                kind: 'command',
                error: error.message,
                reply: error.message,
                results: [],
              };
              job.result = result;
              onControl(result);
              const responses = job.calls
                .filter((c) => !s.canceled.has(c.id))
                .map((c) => ({ id: c.id, name: c.name, response: result }));
              if (responses.length) {
                permitReply(s);
                s.socket.send(JSON.stringify({ toolResponse: { functionResponses: responses } }));
              } else resultNotice(s, job, result);
            }
          })
          .finally(() => {
            job.releaseAdmission?.();
            job.done = true;
            if (current === s) pending(s);
          });
      }
    }
    function end(message = 'Live conversation ended.') {
      const s = current;
      current = null;
      version++;
      if (s) {
        const lastTurn = memoryTurn(s, !s.turnComplete),
          admissionGrace = [...new Set(s.tools.values())].some(
            (j) => j.acknowledging && j.ackSeen && !j.submitted,
          );
        cancelTools(s, { all: true, reason: 'session_end' });
        s.abort.abort();
        clearTimeout(s.saveTimer);
        clearTimeout(s.timeout);
        clearTimeout(s.setupTimeout);
        clearInterval(s.heartbeat);
        clearInterval(s.idle);
        stopPlayback(s);
        s.stream?.getTracks().forEach((t) => t.stop());
        try {
          s.capture?.disconnect();
          s.input?.disconnect();
          s.muteGain?.disconnect();
        } catch {}
        try {
          s.socket?.close(1000, 'Trial ended');
        } catch {}
        s.context?.close()?.catch(() => {});
        if (s.id)
          post('end', { id: s.id, metrics: s.metrics, lastTurn, admissionGrace }, undefined, true)
            .then((result) => {
              if (lastTurn && s.memoryEnabled)
                onMemory(
                  result.memory || {
                    saved: false,
                    reason: 'The server did not confirm saving the final turn.',
                  },
                );
            })
            .catch(() => {
              if (lastTurn && s.memoryEnabled)
                onMemory({
                  saved: false,
                  reason:
                    'Final save could not be confirmed. Keep this transcript open and use Copy transcript.',
                });
            });
        s.rejectSetup?.(new DOMException('Live trial stopped.', 'AbortError'));
      }
      onPending(0);
      onState({ active: false, ready: false, message });
    }
    function play(s, part) {
      if (!part.data || !/audio\/pcm/i.test(part.mimeType || '')) return;
      const samples = pcmAudio(part.data),
        rate = Number(/rate=(\d+)/.exec(part.mimeType || '')?.[1] || 24000);
      if (rate < 8000 || rate > 96000 || samples.length > rate * 30)
        throw Error('Unexpected live audio format.');
      if (s.playhead - s.context.currentTime > 30)
        throw Error('Too much live audio was queued. Please start again.');
      if (!s.turnAudio) {
        s.turnAudio = true;
        s.interruptionHandled = false;
        const delay = Math.max(0, now() - (s.lastVoiceAt || s.textAt || s.connectedAt));
        s.metrics.firstAudioMs ??= delay;
        onMetrics({ lastResponseMs: Math.round(delay), ...s.metrics });
      }
      const buffer = s.context.createBuffer(1, samples.length, rate);
      buffer.copyToChannel(samples, 0);
      const node = s.context.createBufferSource();
      node.buffer = buffer;
      node.connect(s.context.destination);
      s.nodes.add(node);
      node.onended = () => {
        s.playbackEndedAt = now();
        s.nodes.delete(node);
        node.disconnect();
        if (current === s && !s.nodes.size) {
          if (s.oneShot && s.turnComplete) {
            end('Voice test finished.');
            return;
          }
          onState({
            active: true,
            ready: true,
            microphone: s.microphone,
            message: s.microphone ? 'Listening…' : 'Ready · microphone off',
          });
          flushNotices(s);
        }
      };
      s.lastAudioOutputAt = now();
      const at = Math.max(s.context.currentTime + 0.015, s.playhead);
      s.playhead = at + buffer.duration;
      node.start(at);
      const ackTurn = s.ackTarget?.turn || s.turn;
      if (ackTurn) s.spokenTurns.set(ackTurn, { lastAudioAt: Date.now() });
      if (s.ackTarget) s.ackTarget.ackSeen = true;
      onState({
        active: true,
        ready: true,
        microphone: s.microphone,
        message: 'Stella is speaking · you can interrupt',
      });
    }
    async function start({ microphone = true, text = '', oneShot = false } = {}) {
      end('Preparing live conversation…');
      const s = {
        version: version,
        abort: new AbortController(),
        nodes: new Set(),
        notices: [],
        metrics: { turns: 0, interruptions: 0 },
        microphone,
        oneShot,
        tools: new Map(),
        toolRepeats: new Map(),
        replyCredit: 0,
        responseActive: false,
        commandTurns: new Map(),
        spokenTurns: new Map(),
        canceled: new Set(),
        turn: 0,
        userText: '',
        assistantText: '',
        memorySequence: 0,
        awaitingUser: true,
        playhead: 0,
        turnAudio: false,
        lastActivity: now(),
      };
      current = s;
      onState({
        active: true,
        ready: false,
        message: microphone ? 'Preparing microphone…' : 'Connecting voice test…',
      });
      const valid = () => current === s && !s.abort.signal.aborted;
      try {
        if (!AudioContext || !Socket)
          throw Error('This browser does not support the live voice trial.');
        s.context = new AudioContext();
        await s.context.resume();
        if (!valid()) return false;
        if (microphone) {
          const stream = await getMedia({
            audio: {
              channelCount: 1,
              echoCancellation: true,
              noiseSuppression: true,
              autoGainControl: true,
            },
            video: false,
          });
          if (!valid()) {
            stream.getTracks().forEach((t) => t.stop());
            return false;
          }
          s.stream = stream;
          await s.context.audioWorklet.addModule('/stella-live-capture.js');
          if (!valid()) return false;
          s.input = s.context.createMediaStreamSource(stream);
          s.capture = new Worklet(s.context, 'stella-live-capture');
          s.muteGain = s.context.createGain();
          s.muteGain.gain.value = 0;
          s.input.connect(s.capture);
          s.capture.connect(s.muteGain);
          s.muteGain.connect(s.context.destination);
          s.capture.port.onmessage = (event) => {
            if (!valid() || !s.ready || !s.microphone) return;
            const bytes = new Uint8Array(event.data);
            let energy = 0;
            const view = new DataView(event.data);
            for (let i = 0; i < bytes.length; i += 2) {
              const value = view.getInt16(i, true) / 32768;
              energy += value * value;
            }
            if (Math.sqrt(energy / (bytes.length / 2)) > 0.015) {
              s.lastVoiceAt = now();
              s.lastActivity = now();
            }
            if (s.socket.bufferedAmount > 65536) {
              end('The audio connection could not keep up. Start the trial again.');
              return;
            }
            s.socket.send(
              JSON.stringify({
                realtimeInput: { audio: { data: base64(bytes), mimeType: 'audio/pcm;rate=16000' } },
              }),
            );
          };
        }
        const session = await post(
          'session',
          { controls: { ...getControlContext(), enabled: !oneShot } },
          s.abort.signal,
        );
        if (!valid()) return false;
        s.id = session.id;
        s.controlsEnabled = session.controlsEnabled === true;
        s.requireAcknowledgement = session.acknowledgementMode === 'native-first';
        s.memoryEnabled = session.memoryEnabled === true;
        s.socket = new Socket(
          session.socket + '?access_token=' + encodeURIComponent(session.token),
        );
        s.timeout = setTimeout(() => {
          if (valid()) end('The five-minute trial ended. Start another when ready.');
        }, session.maxSessionSeconds * 1000);
        s.taskProtocol = session.taskProtocol;
        await new Promise((resolve, reject) => {
          s.rejectSetup = reject;
          s.setupTimeout = setTimeout(
            () =>
              reject(
                Error('Google did not finish connecting. Check free-tier access and try again.'),
              ),
            15000,
          );
          s.socket.onopen = () => {
            if (valid()) s.socket.send(JSON.stringify({ setup: session.setup }));
          };
          s.socket.onmessage = (event) =>
            (s.incoming = (s.incoming || Promise.resolve()).then(async () => {
              try {
                if (!valid()) return;
                const raw = typeof event.data === 'string' ? event.data : await event.data.text();
                if (!valid()) return;
                if (raw.length > 2000000) throw Error('The live audio message was too large.');
                const message = JSON.parse(raw);
                if (message.setupComplete) {
                  clearTimeout(s.setupTimeout);
                  s.rejectSetup = null;
                  s.ready = true;
                  s.connectedAt = now();
                  s.lastActivity = now();
                  resolve();
                  onState({
                    active: true,
                    ready: true,
                    microphone: s.microphone,
                    message: s.microphone ? 'Listening…' : 'Ready · microphone off',
                  });
                  return;
                }
                if (message.error)
                  throw Error(
                    'Google ended the trial. Check the key, model access and free quota.',
                  );
                if (message.goAway) {
                  end('Google ended this session. Start a new trial when ready.');
                  return;
                }
                if (message.toolCallCancellation)
                  cancelTools(s, {
                    callIds: message.toolCallCancellation.ids || [],
                    provider: true,
                    reason: 'provider_generation_canceled',
                  });
                if (message.toolCall) {
                  if (!s.controlsEnabled)
                    throw Error('Device tools are disabled in this voice test.');
                  dispatchTools(s, message.toolCall.functionCalls || []);
                }
                if (message.voiceActivity?.type === 'ACTIVITY_START') {
                  const wasSpeaking = s.nodes.size > 0;
                  if (!s.userSpeaking) userTurn(s);
                  permitReply(s);
                  if (wasSpeaking) {
                    stopPlayback(s);
                    s.turnAudio = false;
                    s.metrics.interruptions++;
                    s.interruptionHandled = true;
                    onState({
                      active: true,
                      ready: true,
                      microphone: s.microphone,
                      message: 'Listening to your interruption…',
                    });
                  }
                }
                if (message.voiceActivity?.type === 'ACTIVITY_END') {
                  s.userSpeaking = false;
                  explicitStop(s);
                  flushNotices(s);
                }
                const content = message.serverContent;
                if (!content) return;
                if (content.interrupted) {
                  if (!s.userSpeaking) userTurn(s);
                  stopPlayback(s);
                  s.turnAudio = false;
                  if (!s.interruptionHandled) s.metrics.interruptions++;
                  s.interruptionHandled = false;
                  onState({
                    active: true,
                    ready: true,
                    microphone: s.microphone,
                    message: 'Listening to your interruption…',
                  });
                }
                if (content.inputTranscription?.text) {
                  if (s.awaitingUser) userTurn(s);
                  if (!s.userText.trim()) permitReply(s);
                  s.userText += content.inputTranscription.text;
                  s.textUpdated = Date.now();
                  s.inputFinished = !!content.inputTranscription.finished;
                  s.lastActivity = now();
                  onTranscript({
                    role: 'You',
                    text: content.inputTranscription.text,
                    final: !!content.inputTranscription.finished,
                  });
                }
                if (content.inputTranscription?.finished) {
                  s.inputFinished = true;
                  s.ignoreInput = !!fragment(s.userText, s.previousTurn);
                  const normal = (x) =>
                      String(x || '')
                        .toLowerCase()
                        .replace(/[^\p{L}\p{N}]+/gu, ' ')
                        .trim(),
                    heard = normal(s.userText),
                    spoken = normal(s.recentAssistant);
                  if (
                    s.microphone &&
                    heard.length >= 16 &&
                    heard.split(' ').length >= 4 &&
                    spoken.includes(heard) &&
                    now() -
                      Math.max(s.lastAudioOutputAt || -Infinity, s.playbackEndedAt || -Infinity) <
                      2500
                  ) {
                    s.ignoreInput = true;
                    stopPlayback(s);
                  }
                  if (!s.ignoreInput) explicitStop(s);
                }
                if (s.ignoreInput && !s.notices.length && !s.awaitingResult) {
                  if (content.turnComplete) {
                    s.awaitingUser = true;
                    s.userSpeaking = false;
                    s.responseActive = false;
                    s.turnComplete = true;
                    s.ignoreInput = false;
                    s.replyCredit = 0;
                    flushNotices(s);
                  }
                  return;
                }
                const hasOutput =
                  !!content.outputTranscription?.text ||
                  !!content.modelTurn?.parts?.some((p) => p.inlineData);
                if (hasOutput && !s.responseActive) {
                  if (!s.replyCredit) {
                    end(
                      'Stella paused an unexpected reply without a new request. Accepted tasks continue; start a new conversation when ready.',
                    );
                    return;
                  }
                  s.replyCredit = 0;
                  s.responseActive = true;
                }
                if (content.modelTurn) s.userSpeaking = false;
                if (content.outputTranscription?.text) {
                  if (s.replyBreak && s.assistantText.trim()) {
                    s.assistantText += '\n';
                    onTranscript({ role: 'Stella', text: '', final: true });
                  }
                  s.replyBreak = false;
                  s.assistantText += content.outputTranscription.text;
                  s.recentAssistant = s.assistantText.slice(-4000);
                  onTranscript({
                    role: 'Stella',
                    text: content.outputTranscription.text,
                    final: !!content.outputTranscription.finished,
                  });
                }
                for (const part of content.modelTurn?.parts || [])
                  if (part.inlineData) play(s, part.inlineData);
                if (content.outputTranscription?.finished) s.replyBreak = true;
                if (content.inputTranscription?.text || content.outputTranscription?.text)
                  checkpoint(s);
                if (content.turnComplete) {
                  s.awaitingResult = false;
                  s.replyBreak = true;
                  s.responseActive = false;
                  s.turnCompletedAt = Date.now();
                  saveTurn(s);
                  s.awaitingUser = true;
                  s.userSpeaking = false;
                  s.metrics.turns++;
                  s.turnComplete = true;
                  s.turnAudio = false;
                  s.textAt = null;
                  s.lastVoiceAt = null;
                  onTranscript({ role: 'Stella', text: '', final: true });
                  onTranscript({ role: 'You', text: '', final: true });
                  onMetrics({ ...s.metrics });
                  if (s.oneShot && !s.nodes.size) end('Voice test finished.');
                  else flushNotices(s);
                }
              } catch {
                if (valid())
                  end(
                    'Live voice could not continue. Check Google’s model access or quota, then start again.',
                  );
              }
            }));
          s.socket.onerror = () => {
            if (valid())
              end('Could not connect to Google Live. Check model access, internet and free quota.');
          };
          s.socket.onclose = () => {
            if (valid()) end('Google closed the live connection. No paid fallback was attempted.');
          };
        });
        if (!valid()) return false;
        s.heartbeat = setInterval(() => {
          post('heartbeat', { id: s.id }, s.abort.signal).catch((e) => {
            if (valid()) end(e.message || 'The trial expired or its settings changed.');
          });
        }, 5000);
        s.idle = setInterval(() => {
          if (
            valid() &&
            now() - s.lastActivity > 60000 &&
            !s.nodes.size &&
            !pending(s) &&
            ![...s.tools.values()].some((j) => j.submitted && !j.done && !j.abort.signal.aborted)
          )
            end('Live conversation ended after one minute of inactivity.');
        }, 5000);
        if (text) sendText(text);
        return true;
      } catch (error) {
        if (valid())
          end(
            error.name === 'NotAllowedError'
              ? 'Microphone access was not granted. You can still use Test voice response.'
              : error.message,
          );
        return false;
      }
    }
    function sendText(text) {
      const s = current;
      if (!s?.ready || typeof text !== 'string' || !text.trim() || text.length > 1000) return false;
      userTurn(s);
      s.userText = text.trim();
      permitReply(s);
      s.inputFinished = true;
      explicitStop(s);
      s.userSpeaking = false;
      s.textAt = now();
      s.lastVoiceAt = null;
      s.lastActivity = now();
      s.turnAudio = false;
      s.turnComplete = false;
      stopPlayback(s);
      s.socket.send(JSON.stringify({ realtimeInput: { text: text.trim() } }));
      return true;
    }
    function mute() {
      const s = current;
      if (!s?.stream) return;
      s.microphone = !s.microphone;
      s.stream.getAudioTracks().forEach((t) => (t.enabled = s.microphone));
      if (!s.microphone)
        s.socket?.send(JSON.stringify({ realtimeInput: { audioStreamEnd: true } }));
      onState({
        active: true,
        ready: true,
        microphone: s.microphone,
        message: s.microphone ? 'Listening…' : 'Microphone muted',
      });
    }
    return { start, end, sendText, mute, stopCommands, progress, isActive: () => !!current };
  }
  if (typeof module !== 'undefined')
    module.exports = { createLive, pcmAudio, base64, createToolTransport };
  else root.createStellaLive = createLive;
})(typeof window === 'undefined' ? globalThis : window);
