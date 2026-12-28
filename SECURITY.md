# Security

AI Usage Monitor is a small local, read-only tool. Public source is currently pre-release; no stable releases have been issued.

## Safe operation

- Keep the default local-only binding unless tablet access is needed.
- Enable LAN access only on a trusted private network. LAN connections are plain HTTP; the persistent random URL is a bearer secret, not encryption.
- Never forward the dashboard port or expose it to the internet.
- Avoid posting full dashboard URLs, access keys, account statistics or logs that reveal private information.
- Review scripts before running them and keep the official Codex CLI and a supported Node.js LTS up to date.

## Reporting a vulnerability

Use GitHub's private vulnerability reporting feature if it is available in this repository's Security tab. Otherwise, open an issue requesting a private reporting channel without disclosing exploit details, access keys or private account information. Include the affected commit or version, operating system, minimal reproduction using synthetic data, and the impact in the private report. Do not test against other people's monitors.

For a local leak during account switching, stop the monitor first and rotate the saved URL key as described in the README.
