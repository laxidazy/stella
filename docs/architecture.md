# How Stella handles a request

A short answer like “yes” can confirm one specific proposal in the current conversation. A rejected, expired or ambiguous proposal needs a new request. “Try again” can repeat an eligible failed step once within two minutes. When several devices failed, name the device. Relative volume changes, toggles and entire routines are excluded from retries.

YouTube startup checks media state and recent paired playback updates before reading the screen. If a capture is blank or unavailable, Stella can check accessible menu labels. A blank frame alone never triggers a restart or profile selection. Opening the app and confirming video playback are separate outcomes. Xbox launches also wait for the console to report that it is on.

```mermaid
flowchart TD
  A[Dashboard or live voice] --> B[Resolve intent and device]
  B --> C{Read or act?}
  C -->|Read| D[Status, memory or deadlines]
  C -->|Act| E[Validate plan]
  E --> F[Schedule by device and dependency]
  F --> G[TV via ADB]
  F --> H[Xbox]
  F --> I[Music Assistant]
  J[YouTube monitor] -->|Direct skip| K[Paired remote]
  J -->|Screen check| G
  G & H & I --> L[Check results]
  L --> A
  D --> A
```

## Follow a command through the code

1. [Voice parsing](../src/voice.js) and [dialogue context](../src/request-dialogue.cjs) turn common phrases and follow-ups into commands. [Live controls](../src/live-controls.cjs) translate tool requests into plans.
2. [Plan validation](../src/ai-controls.cjs) constrains the available actions. [The scheduler](../src/plan-scheduler.cjs) tracks shared resources and prerequisite steps. The TV and console can wake together. Switching inputs waits for both.
3. [The server](../src/server.cjs) dispatches actions to adapters. [Command results](../src/command-results.cjs) distinguish confirmation from an accepted request or a failure.
4. [The ad monitor](../src/ad-skip.cjs) listens for direct YouTube events per TV. Its screen fallback shares device access and checks the button twice before tapping. Skipping depends on the app offering a control.

## Data boundaries

[Storage](../src/storage.cjs) keeps runtime state outside the source tree by default. [Host protection](../src/host-secrets.cjs) handles protected credentials. [Conversation memory](../src/stella-live-memory.cjs) and [diagnostics](../src/stella-diagnostics.cjs) are separate stores. Treat both as private. See [security notes](../SECURITY.md).
