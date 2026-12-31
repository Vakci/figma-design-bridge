# Working on this repository

These rules are for changing Design Bridge itself. To design in Figma with it, read `skill/SKILL.md`.

## Shape

- `plugin/code.js` runs in Figma's sandbox and does all document work. `plugin/ui.html` is the panel: it talks to the bridge and decodes images.
- `bridge.mjs` is the loopback service, `session.mjs` the key files, `client.mjs` the HTTP client, `cli.mjs` the command line, `inline.mjs` local files in commands, `handoff.mjs` the package for code.
- `skill/` is what an agent reads to use the bridge. `test/fake-figma.mjs` stands in for Figma in the tests.
- `docs/` is the reference and troubleshooting.

## Rules

- No dependencies and no build step in the bridge and the plugin. Node.js 22+ standard library only; `plugin/code.js` stays one plain JavaScript file that the sandbox can run.
- Property names are Figma Plugin API names; `padding` is the only shorthand. Confirm a new property or call in `@figma/plugin-typings` before adding it.
- Everything must work on a free Figma account.
- The service listens on loopback only. No endpoint gives anything without the key. Never print, log or commit the key, and never read `.bridge/`.
- Nothing personal in a tracked file: `npm test` scans for paths, addresses and keys.
- Everything a user or an agent sees is English. `README.sr.md` is the one translation; it follows `README.md` section by section, so change them together. The pages in `docs/` are English only.
- `README.md` stays short: what it is, what you need, getting started, links. Details go to `docs/reference.md` and `docs/troubleshooting.md`.

## Tests

- Run `npm test` after every change. Tests use ephemeral ports and temporary folders, never port 3847 and never the real `~/.claude` or `~/.codex`.
- `test/budget.test.mjs` limits the size of the skill and of common answers. Raising a limit needs a reason written there.
- A new or renamed operation goes into the tables in `skill/SKILL.md` and `docs/reference.md`, and a changed default into the skill's list. The tests compare them with `plugin/code.js` and run every JSON example.
- The fake refuses what real Figma refuses. When live Figma behaves differently, change the fake first.
- `examples/react-tailwind` has its own dependencies. After changing it, run `npm test` and `npm run build` there.

## Live Figma

- The tests do not replace a check in Figma. Use an empty document made for it, never someone's work.
- Before editing `plugin/`, press **Cancel** on Figma's "Running Design Bridge" bar while no command is pending: hot reload restarts the plugin. The panel is hidden while the plugin is connected.
- Record what live Figma showed, and mark in `CHANGELOG.md` what has not been seen there.
