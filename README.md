# Stella

**Control two Fire TVs, an Xbox, and music from one Raspberry Pi.**

Ask Stella to get the Xbox ready while a video plays on the other screen. She wakes the console and gaming TV together, waits before switching inputs, and reports which steps she could verify. Use the dashboard, type a request, or connect a voice provider for live conversation.

[Setup](docs/setup.md) · [How it works](docs/architecture.md) · [Privacy](SECURITY.md)

![Stella dashboard with a voice button, text input and shortcuts for gaming, videos and night mode](docs/dashboard.jpg)

*Both screenshots use fictional demo data. No live devices or accounts were connected.*

## Device controls

Expand a device to see its playback state and remote. Here, the top TV is playing YouTube while the bottom TV shows the Xbox on HDMI 1. The music player stays within reach below both screens.

![Expanded Xbox and TV controls showing independent volume sliders, app shortcuts, YouTube monitoring and music playback](docs/controls.jpg)

## One request, two devices

```mermaid
flowchart LR
  A(["Show Xbox on the bottom TV"]) --> B[Wake bottom TV]
  A --> C[Wake Xbox]
  B --> D{Both ready?}
  C --> D
  D -->|Yes| E[Select HDMI 1]
  E --> F[Check active input]
  D -->|No| G[Report the blocked step]
  classDef request fill:#12243d,stroke:#75acff,color:#ffffff
  classDef result fill:#11372e,stroke:#63ccac,color:#ffffff
  class A request
  class F result
```

The [scheduler](src/plan-scheduler.cjs) lets unrelated work continue. The [YouTube monitor](src/ad-skip.cjs) listens for skippable ads independently on each paired TV.

## What you can ask

| Request | What Stella does |
| --- | --- |
| “Show Xbox on the bottom TV.” | Wakes the TV and console together, then selects HDMI 1. |
| “Play a random saved video on the top TV.” | Chooses from the local video collection and checks playback. |
| “Stop the music after this song.” | Tracks the end of the current song through Music Assistant. |
| “What’s due in the next two weeks?” | Reads a locally imported deadline snapshot, including its review date. |

The dashboard also has independent TV remotes, reusable routines, and a history of command results. Voice, music, and console access each require their own setup.

## Quick start

Use Node.js 24 and Android Platform Tools. This version expects two ADB-enabled Fire TVs. For an offline tour of the command logic, run the tests without connecting any devices or accounts.

```sh
node --test tests/*.test.cjs
```

To run the dashboard, copy `.env.example` to `.env`, fill in both TV endpoints as described in [Setup](docs/setup.md), then run from the repository root.

```sh
node --env-file=.env src/server.cjs
```

Open [Stella on localhost](http://localhost:8765). The core server uses Node’s built-in modules. No package installation is required for the dashboard or offline tests.

## Repository map

| Path | Purpose |
| --- | --- |
| [src](src/) | Dashboard, request routing, scheduling and device adapters |
| [native](native/) | Optional Linux audio and wake-word components |
| [tests](tests/) | Offline command, configuration and playback checks |
| [scripts](scripts/) | Pre-publication checks |
| [docs](docs/) | Setup, architecture and integration boundaries |

## Privacy by default

New installations start with phone access, saved Live transcripts, persistent diagnostics, and screenshot archives off. Cloud features still send requests to the providers you connect. Read [what stays on the host](SECURITY.md) before enabling optional services.

## Project status

This is a source distribution for a two-screen setup. Hardware behavior depends on TV firmware, local network access, and provider availability. No accounts, device pairings, model weights, or personal data are supplied. See the [Xbox third-party notice](src/XBOX-NOTICES.txt) for attribution.
