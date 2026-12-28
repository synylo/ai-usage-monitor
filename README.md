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

1. Install a supported Node.js LTS version (20 or newer) and the official Codex CLI.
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

Your settings and saved dashboard URL key are retained. Windows Script Host and Task Scheduler are required for autostart. No admin rights are intended to be needed, but organization policies may prevent task registration.

### macOS / Linux (manual launch)

With Node.js 20+ and the official Codex CLI installed on PATH:

~~~sh
codex login
node AI-Usage-Monitor.cjs
~~~

Add `--lan` for a trusted local network, or `--port=8766` for a different local port. Windows is the original target; macOS and Linux manual use have not been verified with a live subscription on those platforms.

## Understanding the numbers

The dashboard reads data from the signed-in Codex CLI app-server, via local stdio RPC. It requests account status, quota windows and reported token activity; it does not submit a model prompt. The account usage RPC may be unavailable or change between Codex versions. Not all plans or models necessarily expose the same limits, or all token activity. Missing days are not treated as zero.

- Quota percentages and raw tokens are different metrics. The remaining quota is not a fixed count of raw tokens.
- The forecast is a simple extrapolation of mean usage since the start of the current quota window, not guaranteed remaining working time. The budget divides the remaining quota evenly until reset.
- Dollar estimates multiply reported total tokens by a configurable reference rate (initially $2 per million). They are **not actual charges** or a model-specific API bill.
- Data is refreshed every five minutes. The browser polls the local monitor every 15 seconds. Today can be incomplete. Native notifications require an open dashboard, browser permission and a secure context; ordinary LAN HTTP may support only the in-page alert.

## Privacy and security

The dashboard binds to loopback by default. LAN mode is opt-in and uses plain HTTP with a randomly generated persistent secret URL path. Anyone who knows the URL and can reach the server can read the dashboard. Use it only on your own trusted devices and networks, never expose it to the internet, and do not share or screenshot the full URL.

The key, saved dashboard addresses and last usage snapshot are written to `~/.ai-usage-monitor/` in the local user profile. The monitor does not read or export authentication tokens or store raw Codex responses. Codex itself communicates with OpenAI using its existing signed-in session. No analytics or third-party tracking is included. Browser preferences are kept in browser local storage. To clear cached activity or rotate the secret URL, stop the monitor and delete the corresponding local files (`usage.json`, or `access-key` and `dashboard-links.json`).

This is an independent community project, not affiliated with or endorsed by OpenAI.

## Status

Initial public version. The original Windows monitor was tested with Codex CLI 0.180.0; compatibility with future changes is not guaranteed. The public package's smoke tests use simulated RPC responses, not live account data. Windows autostart and the revised Windows CLI resolution still need verification on a clean Windows installation.

## Development

Run `node smoke-test.cjs` on Linux/macOS to test against simulated RPC responses. No live account is needed.

## License

MIT.
