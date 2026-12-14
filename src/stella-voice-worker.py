"""Private stdio worker: no listening port, network calls, or saved audio."""
import base64
import contextlib
import io
import json
import pathlib
import sys
import time

# Reserve stdout for framed replies even if a dependency prints a warning.
protocol = sys.stdout
with contextlib.redirect_stdout(sys.stderr):
    import numpy as np
    import onnxruntime as rt
    import soundfile as sf
    from kokoro_onnx import Kokoro

    root = pathlib.Path(__file__).resolve().parent / 'stella-voice-models'
    options = rt.SessionOptions()
    options.intra_op_num_threads = 4
    options.inter_op_num_threads = 1
    session = rt.InferenceSession(str(root / 'kokoro-v1.0.cpu-int8.onnx'), sess_options=options,
                                  providers=['CPUExecutionProvider'])
    kokoro = Kokoro.from_session(session, str(root / 'voices-v1.0.bin'))


def send(value):
    protocol.write(json.dumps(value, separators=(',', ':')) + '\n')
    protocol.flush()


send({'ready': True})
for line in sys.stdin:
    request = {}
    try:
        request = json.loads(line)
        text, voice, speed = request['text'], request['voice'], request['speed']
        if not isinstance(text, str) or not 1 <= len(text) <= 500:
            raise ValueError('Invalid text')
        if voice not in {'af_heart', 'af_bella', 'af_sarah', 'bf_emma', 'bf_isabella', 'am_michael'}:
            raise ValueError('Invalid voice')
        if not isinstance(speed, (int, float)) or not .7 <= speed <= 1.4:
            raise ValueError('Invalid speed')
        start = time.perf_counter()
        with contextlib.redirect_stdout(sys.stderr):
            samples, rate = kokoro.create(text, voice=voice, speed=float(speed),
                                          lang='en-gb' if voice.startswith('b') else 'en-us')
        samples = np.asarray(samples)
        if not len(samples) or not np.all(np.isfinite(samples)):
            raise ValueError('Invalid audio')
        output = io.BytesIO()
        sf.write(output, samples, rate, format='WAV', subtype='PCM_16')
        send({'id': request['id'], 'audio': base64.b64encode(output.getvalue()).decode('ascii'),
              'seconds': round(len(samples) / rate, 3),
              'ms': round((time.perf_counter() - start) * 1000)})
    except Exception:
        # Do not echo text, paths, or library errors into logs or responses.
        send({'id': request.get('id'), 'error': 'Speech generation failed'})
