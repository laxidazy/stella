const path = require('node:path');
function createCastSelector(
  exec = require('node:child_process').execFile,
  { platform = process.platform } = {},
) {
  async function open() {
    if (platform !== 'win32') return { opened: false, manual: true };
    await new Promise((resolve, reject) =>
      exec(
        path.join(__dirname, 'CastReceiverSelector.exe'),
        ['--open'],
        { windowsHide: true, timeout: 10000, maxBuffer: 10000 },
        (error, out, stderr) =>
          error
            ? reject(Error(String(stderr || 'Could not open Windows Cast. Press Win + K.').trim()))
            : resolve(),
      ),
    );
    return { opened: true, manual: false };
  }
  return { open };
}
function castResult(tv, opened, { stop = false } = {}) {
  const label = tv === 'top' ? 'Top' : 'Bottom',
    receiver =
      tv === 'top'
        ? process.env.STELLA_TOP_RECEIVER || 'Top TV'
        : process.env.STELLA_BOTTOM_RECEIVER || 'Bottom TV';
  const start = opened?.opened ? 'Windows Cast is open.' : 'On your Windows PC, press Win + K.';
  return {
    receiverPrepared: !stop,
    senderSelectionRequired: true,
    castPanelOpened: opened?.opened === true,
    message: stop
      ? start + ' Click Disconnect to stop mirroring. The PC disconnection still needs your action.'
      : label +
        ' TV mirroring receiver opened. ' +
        start +
        ' Select ' +
        receiver +
        ' to connect. The PC screen connection still needs your selection.',
  };
}
module.exports = { createCastSelector, castResult };
