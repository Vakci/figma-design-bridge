# Something is not working

[Back to the README](../README.md)

| What you see | What to do |
| --- | --- |
| Figma: "An error occurred while loading the plugin environment" | The key file does not exist yet. Run `design-bridge start` once or ask your agent to start Design Bridge, then run the plugin again. |
| Only a small "Design Bridge" title bar appears at the bottom of the canvas when you run the plugin | That is how it looks when it works: the panel opens only when something needs you. Ask your agent to check with `design-bridge status`. |
| Panel: "The service is not running. Retrying…" | Ask your agent to start Design Bridge, or run `design-bridge start`. The panel connects by itself. |
| Panel: "The connection key has changed" or "is missing" | If the service is not running, ask your agent to start Design Bridge or run `design-bridge start`. Then run the plugin again. Only a new run reads a new key. |
| Panel: "Another document is connected" or "Another run of this plugin is connected" | One panel holds the connection. Click **Use this document** to move it here, or close the other one. While a command is unfinished the button works only after its time limit of 60 seconds. |
| `TARGET_CHANGED` | Another document, or a new run of the plugin, is connected. Nothing was sent. Run `design-bridge status` and check the document. |
| `"connected":false` | The plugin is not open, or it is busy with a command: then the answer has `pending` and a `note` that says what to do. If it is not open, run it in Figma; `design-bridge status --wait` waits for it for 60 seconds. |
| `outcome: "unknown"`, or "The bridge stopped while the command ran" | The command may have run. Look at the document, or ask with `design-bridge result <request-id>`, before you repeat it. The bridge keeps the last 50 answers, and of those over 1 MB only the newest, until it stops. |
| "Port 3847 is already used", "Version mismatch" | Another program or an older bridge holds the port. Stop it, then run `design-bridge start`. |
| "The answer would carry … bytes" | Read fewer nodes, or export at a lower `--scale` or `--max`. |
| Windows PowerShell: "npm.ps1 (or design-bridge.ps1) cannot be loaded because running scripts is disabled on this system" | PowerShell is set not to run scripts. Use Command Prompt or Git Bash, or write `npm.cmd` and `design-bridge.cmd` in place of `npm` and `design-bridge`. |
| `design-bridge` is not recognized as a command | `npm link` did not run or was not allowed. Run it in the folder of the clone, or write `node <path to the clone>/cli.mjs` wherever a page says `design-bridge`. |

After `git pull`, stop the bridge with Ctrl+C, or ask the agent that started it to, then start it again and run the plugin again.
