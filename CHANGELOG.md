# Changelog

## Unreleased

- `design-bridge` command, installed with `npm link`.
- The plugin connects by itself. The key is persistent, is no longer printed, and `design-bridge rotate` replaces it. Run `rotate` once after upgrading, because 0.2.0 printed the key.
- Every command except `status` and `document` needs `--target <code>` from `design-bridge status`.
- `design-bridge start` and `status --wait`.
- The agent skill lives in `skill/`.
- A privacy scan runs with `npm test`.

## 0.2.0

Local Figma plugin, loopback bridge and CLI. Starting point for the 0.3 work.
