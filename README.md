# AI Usage Monitor

A lightweight, local dashboard for monitoring Codex usage with a ChatGPT subscription. Keep it open on a second monitor or a tablet to see how much quota you have left and plan your work before the next reset.

![Desktop dashboard showing both quota windows and token usage](docs/dashboard.webp)

*Illustrative preview based on the actual interface, edited for clarity with synthetic usage data. Values are not from a real account.*

## Features

- Remaining 5-hour and weekly Codex quotas and reset countdowns.
- Estimated time until the quota runs out at the average pace so far.
- Hourly or daily remaining-quota budget, visualized on a timeline.
- In-page alerts at 10% remaining; optional desktop notifications where the browser supports them.
- Daily and seven-day token activity, historical chart/table and optional additional statistics.
- Configurable estimated API-equivalent token value in USD.
- English and Ukrainian interface, responsive layout and full-screen mode.
- No additional npm dependencies or external dashboard service.

## Additional views

![Expanded statistics and seven-day usage chart](docs/statistics.webp)

<details>
<summary>Mobile dashboard</summary>

<img src="docs/mobile.webp" alt="Mobile layout with vertically stacked quota panels" width="400">

</details>

## Quick start (Windows)

1. Install a currently supported Node.js LTS version (Node.js 24 is recommended) and the official Codex CLI.
2. Open PowerShell and run:

   ~~~powershell
   npm.cmd install -g @openai/codex
   codex.cmd login
   ~~~

   Sign in with your ChatGPT account, not an API key.
3. Download `AI-Usage-Monitor.cjs` and `AI-Usage-Startup.ps1` from this repository into the same folder.
4. Open PowerShell in that folder:

   ~~~powershell
   node .\AI-Usage-Monitor.cjs
   ~~~

5. Open the printed Local URL in your browser. Leave the terminal open for a manual launch.

### Tablet / second device

Run `node .\AI-Usage-Monitor.cjs --lan` and open the printed Tablet URL on a device connected to the same trusted private network. If Windows Firewall prompts you, permit access only on a trusted private network. Do not forward the port through your router. The saved URL path is stable across restarts; your computer's LAN IP address may change.

### Start automatically at sign-in (Windows)

Stop any manual monitor first (Ctrl+C). Run:

~~~powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\AI-Usage-Startup.ps1
~~~

To enable tablet access as well, add `-Lan` to that command. This uses the per-process execution-policy option to run the local installer, not a permanent system-wide change. Review the script before running it.

The installer copies the monitor into your local user application-data directory, registers a per-user logon task and launches it in the background. It prints the dashboard URLs once the server responds. It does not open a browser.

To disable autostart:

~~~powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\AI-Usage-Startup.ps1 -Uninstall
~~~

Your installed files, saved dashboard URL key and settings are retained. The installer requires Windows Script Host with the VBScript engine and Task Scheduler. It checks these prerequisites before interrupting an existing installation, refuses to replace an unrelated scheduled task and attempts to restore the previous task and files if an update fails. If automatic rollback fails, it prints the backup location for manual recovery, including the exported previous task XML when a task existed. No admin rights are intended to be needed, but organization policies may prevent task registration.

### macOS / Linux (manual launch)

With a currently supported Node.js LTS and the official Codex CLI installed on PATH:

~~~sh
codex login
node AI-Usage-Monitor.cjs
~~~

Add `--lan` for a trusted local network, or `--port=8766` for a different local port. Windows is the original target; macOS and Linux manual use have not been verified with a live subscription on those platforms.

## Understanding the numbers

The dashboard reads data from the signed-in Codex CLI app-server, via local stdio RPC. It requests account status, quota windows and reported token activity; it does not submit a model prompt. The account usage RPC may be unavailable or change between Codex versions. Not all plans or models necessarily expose the same limits, or all token activity. Missing days are not treated as zero. The seven-day sum includes only available dates, and incomplete coverage is shown below the value. Dates are selected in the viewing browser’s local time zone; OpenAI’s daily bucket boundaries may differ.

- Quota percentages and raw tokens are different metrics. The remaining quota is not a fixed count of raw tokens.
- The forecast extrapolates mean usage since the start of the current quota window and counts down to the projected exhaustion time. It assumes the same usage pace continues, not guaranteed working time. If the estimate reaches the reset, it shows “Enough until reset”. The budget divides the last reported remaining quota evenly until reset. Expired or stale quotas are hidden rather than assuming a new quota.
- Dollar estimates multiply reported total tokens by a configurable reference rate (initially $2 per million). They are **not actual charges** or a model-specific API bill.
- Data is refreshed every five minutes. Each refresh starts with an empty snapshot and only exposes validated data from the current signed-in session; a failed or incomplete refresh shows only the available validated data. The browser polls the local monitor every 15 seconds and aborts requests after 10 seconds. Today can be incomplete. Native notifications require an open dashboard, browser permission and a secure context; ordinary LAN HTTP may support only the in-page alert.

## Privacy and security

The dashboard binds to loopback by default. LAN mode is opt-in and uses plain HTTP with a randomly generated persistent secret URL path. Anyone who knows the URL and can reach the server can read the dashboard. Use it only on your own trusted devices and networks, never expose it to the internet, and do not share or screenshot the full URL.

The persistent access key and dashboard addresses are written to `~/.ai-usage-monitor/` in the local user profile. Usage data is held only in memory; older versions' `usage.json` is removed at startup when possible. The monitor does not read or export authentication tokens, store account identifiers or retain raw Codex responses. Codex itself communicates with OpenAI using its existing signed-in session. No analytics or third-party tracking is included. Browser preferences are kept in browser local storage. To rotate the secret URL, stop the monitor and delete `access-key` and `dashboard-links.json`; the next start generates a new link. If an old `usage.json` remains after migration, it can be removed manually while stopped.

### Switching accounts

Stop the monitor (Ctrl+C for manual launch, or use the Windows uninstall command to stop the registered task). Sign out of the Codex CLI and sign in to the intended ChatGPT account. Restart the monitor or reinstall autostart with the desired LAN option. No prior account's saved snapshot is loaded. A sign-out while the monitor is running is detected at the next refresh; stop it first to avoid the polling interval exposing the last report.

## Troubleshooting

- **CLI not found / data unavailable:** Check `codex --version` (`codex.cmd --version` for npm installations on Windows) and verify ChatGPT sign-in. Unsupported or malformed RPC responses are treated as unavailable or partial, not successful.
- **Port 8765 in use:** Stop the existing monitor or choose another port for manual launch. The Windows installer uses port 8765.
- **Autostart fails:** Check Task Scheduler and Windows Script Host / VBScript availability; try manual launch. The installer does not modify Windows optional components.
- **Cannot open the tablet address:** Confirm `--lan` or `-Lan`, a trusted private network, current IP address and the relevant private-network firewall permission.

### Full removal (Windows)

First remove autostart with `-Uninstall` (see above) and stop any manually running monitor. The installer retains its copies at `%LOCALAPPDATA%\AI-Usage-Monitor`; if no longer needed, delete that directory. To also remove the dashboard key and saved link, delete `%USERPROFILE%\.ai-usage-monitor`. This invalidates existing dashboard bookmarks. Browser settings can be cleared separately using the browser's site-data controls. Codex credentials and CLI installation are not removed.

This is an independent community project, not affiliated with or endorsed by OpenAI.

## Status

v1.0.0 — initial public version. Two independent AI-assisted code reviews were completed and their findings addressed in source. All ten smoke and regression test groups passed on Linux (Node.js 24.24.0) and Windows PowerShell 5.1 using simulated RPC and browser DOM. On Windows, an existing installation was successfully updated, the scheduled task launched the server, and the dashboard remained accessible at its previous URL. The original monitor was tested with a live ChatGPT subscription using Codex CLI 0.180.0. A clean Windows install, launch after reboot, uninstall, forced rollback, full browser automation, separate-device LAN access on the revised build, and macOS still need verification. Compatibility with future CLI changes is not guaranteed.

## Development

Run `node smoke-test.cjs` to test against simulated RPC responses and a minimal browser DOM. The tests cover account changes, malformed data, fresh quota selection, protected endpoints, time estimates, incomplete history, hidden-history cleanup, rejected rate input, aborted polling and stable URLs. No live account is needed. The fixture has passed on Linux and Windows; macOS has not been exercised. With Playwright and Chromium installed separately, set `DASHBOARD_SCREENSHOT` to a file path (and optionally `CHROMIUM_PATH`) to run the full browser test and capture a synthetic-data screenshot.

For security concerns, see [SECURITY.md](SECURITY.md).

## License

MIT.
