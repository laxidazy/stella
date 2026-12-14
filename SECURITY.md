# Privacy and safe sharing

Stella can control real devices and retain personal information. Run it on a trusted host. Keep the dashboard local and avoid exposing its ports to the internet.

## What stays on the host

The default state directory is `~/.local/state/stella`. The Linux credential key and native audio preferences normally live under `~/.config/stella`. Keep those directories private. Conversation history, diagnostics, screen captures, routines, device identifiers and deadlines can reveal personal information even when account tokens are protected.

The local dashboard trusts the account running it and other software on the same host. Use a private OS account. The optional phone bridge is off until explicitly configured and enabled. Treat every paired device as trusted.

Live voice and cloud model requests can send audio, transcripts and selected context to connected providers. Review each integration before enabling it. The offline tests use synthetic inputs.

## Retention defaults

- Fresh installs start with Live conversation memory off. Enabling it allows saved text to be used in future conversations. Facts you explicitly ask to remember and saved settings have separate storage.
- Activity and diagnostics stay in memory by default. Persistent diagnostic logging can include requests, command results and device details. Debug exports and downloaded files remain private material even with redaction.
- The TV screen reader may briefly capture screens. The separate screenshot and text archive is disabled by default. A crash or a device disconnect may leave a temporary file behind.
- Switching off logging does not erase existing history, backups or earlier exports. Review storage and access permissions separately when upgrading. Use a new state directory for a fresh setup.
- Keep provider credentials in the host’s supported credential store. Use HTTPS when Music Assistant is on another machine. Revoke credentials at their provider if they have ever been exposed.

## Before publishing changes

1. Keep local configuration in `.env` and runtime data outside the checkout. Do not add transcripts, backups, screenshots, certificates, exports, models or paired device files.
2. Stage only intended files. Run `node scripts/privacy.cjs` from the repository root and inspect `git diff --cached`. The scanner checks the Git index for common sensitive patterns and unexpected paths. It cannot identify every personal detail or inspect earlier history.
3. Check the author name and email Git will attach to commits. Use a public alias and GitHub’s private email option if needed. A GitHub account and its public activity may still identify the publisher.
4. If a real credential was shared, revoke or rotate it at its provider. Removing the text alone does not invalidate it.
