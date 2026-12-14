const { spawn, execFileSync } = require('node:child_process');
const { performance } = require('node:perf_hooks');
function graph() {
  const rows = JSON.parse(
    execFileSync('pw-dump', [], { timeout: 4000, maxBuffer: 4 * 1024 * 1024 }),
  );
  const nodes = rows
    .filter((x) => x.type === 'PipeWire:Interface:Node')
    .map((x) => ({
      id: x.id,
      name: x.info?.props?.['node.name'],
      description: x.info?.props?.['node.description'] || '',
      kind: x.info?.props?.['media.class'],
    }));
  return {
    sinks: nodes.filter((x) => x.kind === 'Audio/Sink' && !/dummy|auto_null/i.test(x.name)),
    sources: nodes.filter((x) => x.kind === 'Audio/Source' && !/monitor/i.test(x.name)),
  };
}
function choose(devices, configured, pattern) {
  return configured
    ? devices.find((x) => x.name === configured)
    : devices.find((x) => pattern.test(x.name + ' ' + x.description));
}
function makeAudio({ sink, source, halfDuplex = true, launch = spawn, onFailure = () => {} }) {
  let speaking = 0;
  class Context {
    constructor() {
      this.started = performance.now();
      this.destination = {};
      this.nodes = new Set();
      this.audioWorklet = { addModule: async () => {} };
      this.closed = false;
    }
    get currentTime() {
      return (performance.now() - this.started) / 1000;
    }
    async resume() {}
    stopOutput() {
      const player = this.player;
      this.player = null;
      if (player) {
        player.intentionalStop = true;
        player.stdin.destroy();
        player.kill();
      }
    }
    fail(message) {
      if (this.failed || this.closed) return;
      this.failed = true;
      this.stopOutput();
      onFailure(message);
    }
    createBuffer(ch, length, rate) {
      const data = new Float32Array(length);
      return { duration: length / rate, rate, data, copyToChannel: (x) => data.set(x) };
    }
    createBufferSource() {
      const ctx = this,
        node = {
          connect() {},
          disconnect() {},
          stop() {
            clearTimeout(node.begin);
            clearTimeout(node.finish);
            ctx.nodes.delete(node);
            speaking = ctx.nodes.size;
            ctx.stopOutput();
          },
          start(at) {
            ctx.nodes.add(node);
            speaking = ctx.nodes.size;
            node.begin = setTimeout(
              () => {
                if (ctx.closed) return;
                try {
                  if (node.buffer.rate !== 24000) throw Error('Unexpected voice sample rate');
                  if (!ctx.player) {
                    const player = launch(
                      'pw-cat',
                      [
                        '--playback',
                        '--raw',
                        '--rate',
                        '24000',
                        '--channels',
                        '1',
                        '--format',
                        's16',
                        '--latency',
                        '100ms',
                        '--target',
                        sink,
                        '-',
                      ],
                      { stdio: ['pipe', 'ignore', 'pipe'] },
                    );
                    ctx.player = player;
                    player.stderr.on('data', () => {});
                    player.on('error', () => {
                      if (!player.intentionalStop) ctx.fail('Audio output could not start.');
                    });
                    player.on('exit', () => {
                      if (!player.intentionalStop) ctx.fail('Audio output disconnected.');
                    });
                    player.stdin.on('error', () => {
                      if (!player.intentionalStop) ctx.fail('Audio output disconnected.');
                    });
                  }
                  if (ctx.player.stdin.writableLength > 24000 * 2 * 5)
                    throw Error('Audio output is stalled');
                  const pcm = Buffer.alloc(node.buffer.data.length * 2);
                  node.buffer.data.forEach((v, i) =>
                    pcm.writeInt16LE(
                      Math.round(Math.max(-1, Math.min(1, v)) * (v < 0 ? 32768 : 32767)),
                      i * 2,
                    ),
                  );
                  ctx.player.stdin.write(pcm);
                  node.finish = setTimeout(
                    () => {
                      ctx.nodes.delete(node);
                      speaking = ctx.nodes.size;
                      node.onended?.();
                    },
                    node.buffer.duration * 1000 + 100,
                  );
                } catch {
                  ctx.fail('Audio output failed.');
                }
              },
              Math.max(0, (at - ctx.currentTime) * 1000),
            );
          },
        };
      return node;
    }
    createGain() {
      return { gain: { value: 0 }, connect() {}, disconnect() {} };
    }
    createMediaStreamSource(stream) {
      return {
        connect(worklet) {
          stream.begin(worklet);
        },
        disconnect() {
          stream.stop();
        },
      };
    }
    async close() {
      this.closed = true;
      for (const node of this.nodes) node.stop();
      this.stopOutput();
    }
  }
  class Worklet {
    constructor() {
      this.port = {};
    }
    connect() {}
    disconnect() {}
  }
  async function getMedia() {
    if (!source) throw Error('The selected microphone is not connected.');
    let child,
      stopped = false;
    const track = {
      enabled: true,
      stop() {
        stopped = true;
        child?.kill();
      },
    };
    return {
      getTracks: () => [track],
      getAudioTracks: () => [track],
      stop: () => track.stop(),
      begin(worklet) {
        child = launch(
          'pw-cat',
          [
            '--record',
            '--raw',
            '--rate',
            '16000',
            '--channels',
            '1',
            '--format',
            's16',
            '--target',
            source,
            '-',
          ],
          { stdio: ['ignore', 'pipe', 'pipe'] },
        );
        let pending = Buffer.alloc(0);
        child.stderr.on('data', () => {});
        child.on('error', () => {
          if (!stopped) onFailure('Microphone could not start.');
        });
        child.on('exit', () => {
          if (!stopped) onFailure('Microphone disconnected.');
        });
        child.stdout.on('data', (chunk) => {
          pending = Buffer.concat([pending, chunk]);
          while (pending.length >= 2560) {
            const frame = Buffer.from(pending.subarray(0, 2560));
            pending = pending.subarray(2560);
            if (!track.enabled || (halfDuplex && speaking)) frame.fill(0);
            worklet.port.onmessage?.({
              data: frame.buffer.slice(frame.byteOffset, frame.byteOffset + frame.byteLength),
            });
          }
        });
      },
    };
  }
  return { AudioContext: Context, Worklet, getMedia };
}
module.exports = { graph, choose, makeAudio };
