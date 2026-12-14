const { randomUUID } = require('node:crypto');
const fs = require('node:fs');
const PNG = Buffer.from('89504e470d0a1a0a', 'hex'),
  IEND = Buffer.from('0000000049454e44ae426082', 'hex');
function validPng(data) {
  return (
    Buffer.isBuffer(data) &&
    data.length >= 45 &&
    data.subarray(0, 8).equals(PNG) &&
    data.toString('ascii', 12, 16) === 'IHDR' &&
    data.readUInt32BE(16) > 0 &&
    data.readUInt32BE(16) <= 8192 &&
    data.readUInt32BE(20) > 0 &&
    data.readUInt32BE(20) <= 8192 &&
    data.subarray(-12).equals(IEND)
  );
}
async function captureScreen(
  run,
  serial,
  file,
  { wait = (ms) => new Promise((r) => setTimeout(r, ms)), onEvent = () => {} } = {},
) {
  for (let attempt = 0; attempt < 2; attempt++) {
    const stream = attempt === 0 && typeof run.binary === 'function',
      remote = stream ? null : '/sdcard/stella-screen-' + randomUUID() + '.png',
      temporary = file + '.' + randomUUID() + '.tmp',
      started = Date.now();
    try {
      if (stream) {
        const image = await run.binary(['-s', serial, 'exec-out', 'screencap', '-p'], 15000);
        if (!validPng(image))
          throw Object.assign(Error('The TV returned an incomplete screen image.'), {
            code: 'INVALID_SCREEN_IMAGE',
          });
        fs.writeFileSync(temporary, image, { mode: 0o600 });
        fs.renameSync(temporary, file);
        return { method: 'stream', attempts: 1 };
      }
      await run(['-s', serial, 'shell', 'screencap', '-p', remote], attempt ? 15000 : 10000);
      await run(['-s', serial, 'pull', remote, file], 10000);
      return { method: 'file', attempts: attempt + 1 };
    } catch (e) {
      if (['AbortError', 'TimeoutError'].includes(e.name)) throw e;
      const event = {
        stage: 'screen_capture_retry',
        outcome: 'retry',
        method: stream ? 'stream' : 'file',
        attempt: attempt + 1,
        errorCode: String(e.code || 'CAPTURE_FAILED'),
        elapsedMs: Date.now() - started,
        message:
          'Could not capture a fresh TV screen; ' +
          (attempt ? 'both capture attempts failed.' : 'trying the bounded fallback.'),
      };
      onEvent(event);
      if (attempt === 1)
        throw Object.assign(
          Error(
            'The TV did not provide a fresh screen image. Wait for YouTube to finish loading, then retry. No unverified menu option was selected.',
          ),
          { code: 'TV_SCREEN_CAPTURE_FAILED', cause: e },
        );
      await wait(500);
    } finally {
      try {
        fs.unlinkSync(temporary);
      } catch {}
      if (remote)
        try {
          await run(['-s', serial, 'shell', 'rm', '-f', remote], 3000);
        } catch {}
    }
  }
}
module.exports = { captureScreen, validPng };
