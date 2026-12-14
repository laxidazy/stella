# Running Stella

## Start with the dashboard

1. Install Node.js 24 and Android SDK Platform Tools on the host. Confirm `node --version` and `adb version` work.
2. Connect each Fire TV to your trusted local network. Enable ADB debugging on the TVs you control, connect with `adb connect <address>:<port>`, and accept the authorization prompts on those screens. Check both targets with `adb devices`.
3. Copy `.env.example` to `.env` next to the README. Set `STELLA_TOP_TV` and `STELLA_BOTTOM_TV` to the corresponding IPv4 and port pairs. Use the same format as the first column of `adb devices`. The server refuses to start with missing or malformed targets.
4. Run `node --env-file=.env src/server.cjs` and open [the dashboard](http://localhost:8765) on that host. Use the device cards to check connectivity before running a routine.

If you use npm, `npm start` runs the same server. No third-party JavaScript dependencies are required.

## Host settings

| Variable | Purpose |
| --- | --- |
| `STELLA_ADB` | Executable name or absolute path to ADB |
| `STELLA_ALWAYS_ON` | Set to `1` to keep the service active when the dashboard closes |
| `STELLA_PI` | Set to `1` for Raspberry Pi descriptions on Linux |
| `STELLA_STATE_DIR` | Optional private directory outside this checkout for account data and history |
| `STELLA_YOUTUBE_PROFILE` | Optional exact display name for the profile picker. With no unique verified match, select manually. |
| `STELLA_TOP_RECEIVER`, `STELLA_BOTTOM_RECEIVER` | Optional Windows Cast labels |
| `STELLA_SCHOOL_HOST` | Optional school hostname for validating HTTPS deadline sources |
| `STELLA_REMOTE_BIND` | Optional private IPv4 address assigned to this host. The default leaves phone pairing unavailable. |
| `STELLA_PERSIST_DIAGNOSTICS` | Set to `1` to write activity and diagnostic details to local storage. Defaults to `0`. |
| `STELLA_AD_DIAGNOSTICS` | Set to `1` to keep local TV screenshots and recognized text for troubleshooting. Defaults to `0`. |

A previously saved `host-config.json` in the state directory takes priority over the TV environment variables. Use a fresh state directory for a new installation.

## Optional integrations

- **Xbox** — Supply your own compatible public OAuth client ID in `STELLA_XBOX_CLIENT_ID`. Pair through the dashboard and enable remote features on the console. Gaming plans expect HDMI 1 on the bottom TV.
- **Speech and AI** — Connect supported providers from the dashboard. Availability depends on the provider, account permissions and model. A running browser session is required for browser voice input.
- **Music** — Configure Music Assistant with a provider and player first. Enter its address and access token in Stella’s music settings. Use localhost for a server on this host or a trusted HTTPS endpoint on a private network. Verify playback on the intended output.
- **Linux screen reading** — Install Tesseract, Python 3 and Pillow. The certificate helper also needs Python’s cryptography package. Windows uses PowerShell and Windows OCR.
- **YouTube** — The direct remote worker expects per-TV pairing state and a Python environment under `src/youtube-lounge-runtime` with [these requirements](../src/youtube-lounge-requirements.txt). Pairing state and a pairing installer are not included. The separate screen reader checks for visible controls.
- **Local speech** — The optional voice worker expects a Python environment in `src/stella-voice-runtime` with [voice dependencies](../src/stella-voice-requirements.txt). Supply `kokoro-v1.0.cpu-int8.onnx` and `voices-v1.0.bin` in `src/stella-voice-models` under their applicable licenses.
- **Native audio** — The experimental [Linux companion](../native/native.cjs) uses its own audio tools and microphone setup. It runs separately with `node --env-file=.env native/native.cjs`. The optional wake worker needs Vosk and a separately installed model.
- **Windows mirroring** — The optional Cast launcher needs a locally built `src/CastReceiverSelector.exe` from [the C# source](../src/CastReceiverSelector.cs). Select the receiver yourself in Windows Cast.

## Optional phone access

Leave this off on shared or untrusted networks. To use it, set `STELLA_REMOTE_BIND` in your private environment to a private IPv4 address assigned to the host. Restart Stella, enable Phone access on the host and generate a one-time code. Verify the certificate fingerprint directly on the host before trusting any local certificate. A paired device can control devices and use connected assistant services, including personal context. Review transcripts and diagnostics on the host. Turning off phone access revokes paired sessions.

## Deadline snapshots

Stella reads an imported review. It does not log into a school account or schedule a refresh on a new installation. Prepare a private JSON file outside the repository with a current ISO timestamp in `checkedAt`, a `courses` array and a `deadlines` array.

Each course needs `course` and `complete`. Give incomplete courses a short `note`. Each deadline needs `course`, `title`, `date` in YYYY-MM-DD format, `timing` and an HTTPS source `url`. The reader uses Eastern time. Pipe the document to `node --env-file=.env src/school-deadlines.cjs import`. Check the returned timestamp and counts.
