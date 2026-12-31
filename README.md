# Design Bridge

[Srpski](README.sr.md)

Design Bridge lets your coding agent (Claude Code, Codex or another one that can run commands) design in the Figma file you have open. You say what you want, and it creates native layers, components, Auto Layout, styles and variables, so you can go on editing everything by hand.

It needs no Figma API token and no paid Figma plan, and nothing leaves your computer except what your agent sends to its own model.

## What you need

- The Figma desktop app and a free Figma account. A local plugin cannot be loaded in the browser.
- [Node.js](https://nodejs.org) 22 or newer, and Git.
- A coding agent that can run terminal commands.

So far it has been used with live Figma on Windows only.

## Get started

**1. Install it, once.** Ask your agent to run these commands in your home folder, or run them yourself:

```sh
git clone https://github.com/Vakci/figma-design-bridge.git
cd figma-design-bridge
npm link
design-bridge install-skill --claude
```

For Codex, change last line to be  `design-bridge install-skill --codex`. Keep the folder where it is: Figma loads the plugin from it.
Alternatively, just point your coding agent to this repo and ask it to install it

**2. Start it.** Open a new conversation with your agent and say: **Start Design Bridge.**

**3. Open the plugin in Figma.** The first time, import it: in the Figma desktop app open a design file, choose **Plugins → Development → Import plugin from manifest…** and pick `manifest.json` in the folder from step 1. Then run **Plugins → Development → Design Bridge**. A small **Design Bridge** window appears at the bottom of the canvas. It opens into a panel only when something needs you.

**4. Ask for what you want.** For example:

> Use Design Bridge. Design a pricing card with three plans in a new frame.

> Use Design Bridge. Make a color palette from logo.png in all six harmonies, as one component I can switch.

> Use Design Bridge. Package the selected frame for handoff to code.

Next time, begin at step 2. The import in step 3 is needed only once.

## Good to know

- Every change can be taken back with Undo in Figma.
- To stop the plugin, close the small **Design Bridge** window, or close the file. The service then stops by itself three minutes later, so nothing is left running.
- The agent knows how Figma works, not your taste. Give it your project's design guidelines, or a skill for typography, color and layout, and it will apply them.

## More

- [Something is not working](docs/troubleshooting.md)
- [Reference](docs/reference.md): the commands for a terminal, every operation, limits and security
- [Changelog](CHANGELOG.md)

## License

MIT. See [LICENSE](LICENSE).
