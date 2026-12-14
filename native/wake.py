import sys, json
from vosk import Model, KaldiRecognizer, SetLogLevel
SetLogLevel(-1)
recognizer = KaldiRecognizer(Model(sys.argv[1]), 16000, '["stella", "[unk]"]')
recognizer.SetWords(True)
while True:
    data = sys.stdin.buffer.read(2560)
    if not data:
        break
    if recognizer.AcceptWaveform(data):
        result = json.loads(recognizer.Result())
        if result.get('text') == 'stella' and any(w.get('word') == 'stella' and w.get('conf', 0) >= 0.85 for w in result.get('result', [])):
            print('STELLA_WAKE', flush=True)
