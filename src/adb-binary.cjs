const { execFile } = require('node:child_process');
function createBinaryRunner({ adb, getSignal = () => undefined, exec = execFile } = {}) {
  return async (args, timeout = 15000) => {
    const signal = getSignal();
    signal?.throwIfAborted();
    return new Promise((resolve, reject) =>
      exec(
        adb,
        args,
        {
          encoding: 'buffer',
          timeout,
          maxBuffer: 40 * 1024 * 1024,
          windowsHide: true,
          ...(signal ? { signal } : {}),
        },
        (error, out) => {
          if (signal?.aborted) return reject(signal.reason);
          if (error) {
            if (error.killed || error.signal) error.code = 'ADB_TIMEOUT';
            reject(error);
          } else if (!Buffer.isBuffer(out))
            reject(Error('ADB did not provide binary screen data.'));
          else resolve(out);
        },
      ),
    );
  };
}
module.exports = { createBinaryRunner };
