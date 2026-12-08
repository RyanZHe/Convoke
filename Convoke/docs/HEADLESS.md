# Always-on host: `convoke serve`

Teammates run inside a Convoke runtime. The desktop app's runtime stops when the computer sleeps, so a
weekday-morning check at 8:30 waits until you open the lid. `convoke serve` runs the same runtime (the
local server, the teammate runner, schedules, triggers, Spaces, and two-way channels) without Electron,
on a Linux server, in Docker, or under systemd. The desktop app and paired phones attach to it.

| Host | Label in the app | Runs scheduled teammates |
| --- | --- | --- |
| The desktop app's own runtime | **Local · runs while awake** | Only while the computer is awake. Missed checks run once on wake. |
| `convoke serve` on a server | **VPS · always on** (your `--label`) | Around the clock. |

## Requirements

- Node.js 22.13 or later and Git.
- The agent CLIs or API keys your teammates use, installed and signed in **on the server**. Unattended
  teammate runs follow the same provider rules as on the desktop. See [PROVIDER-TERMS.md](PROVIDER-TERMS.md):
  use API keys or an unmodified CLI that you signed in to yourself.

## Run it

```sh
git clone https://github.com/<you>/convoke.git && cd convoke/Convoke
npm ci --omit=dev
node src/cli.js serve --label VPS
# {"serving":"http://127.0.0.1:3789","label":"VPS","data":"/home/me/.convoke","token":"convoke token"}
node src/cli.js token
# {"token":"<64 hex characters>","data":"/home/me/.convoke"}
```

| Option | Default | Meaning |
| --- | --- | --- |
| `--host` | `127.0.0.1` | Loopback, or this machine's Tailscale address (100.64.0.0/10, fd7a:115c:a1e0::/48). Loopback always stays on for the local CLI. |
| `--port` | `3789` | The port to listen on. |
| `--data` | `$CONVOKE_HOME` or `~/.convoke` | State, teammate workspaces, Spaces, and the access token. |
| `--label` | the host name | The name the desktop app shows. |
| `--allow-host` | none | Another host name requests may use, such as the name `tailscale serve` gives the machine. Repeatable. |

Convoke refuses to listen on a LAN or public address. Its agents can read and change files and use your
provider accounts, so the runtime is reachable only through loopback or an encrypted tunnel.

The access token is in `<data>/headless.token` (mode 0600). It survives restarts so an attached desktop keeps
working. To replace it, stop the server, delete the file, and start again. Every request needs it, through the
`X-Convoke-Token` header or, in a browser, the user `convoke` with the password from `convoke browser`.

Other CLI commands (`list`, `launch`, `wait`, `stop`) find a running `convoke serve` automatically when no
desktop runtime is open, or explicitly with `CONVOKE_PROFILE=<data>`.

## Reach it from your laptop

Pick one.

**Tailscale (recommended).** Run Convoke on loopback and let Tailscale publish it inside your tailnet over HTTPS:

```sh
node src/cli.js serve --label VPS --allow-host convoke-vps.your-tailnet.ts.net
tailscale serve --bg 3789
```

In the desktop app, open **Settings → General → Runtime host** and enter `https://convoke-vps.your-tailnet.ts.net`,
the token, and a name. Convoke checks the token before switching and restarts against the server.

**Direct Tailscale address.** `serve --host 100.x.y.z` adds a listener on that address. Attach to
`http://100.x.y.z:3789`; WireGuard encrypts the traffic.

**SSH tunnel.** Keep the default loopback listener and forward a local port:

```sh
ssh -N -L 3789:127.0.0.1:3789 you@server
```

Attach to `http://127.0.0.1:3789` while the tunnel is open.

The desktop app accepts only these three kinds of address, because the token travels with every request.
If the server cannot be reached at startup, the app falls back to this computer's runtime and says so in
**Runtime host**; **Use this computer** clears the remote host.

## systemd

```ini
# /etc/systemd/system/convoke.service
[Unit]
Description=Convoke always-on host
After=network-online.target
Wants=network-online.target

[Service]
User=convoke
WorkingDirectory=/opt/convoke/Convoke
Environment=CONVOKE_HOME=/var/lib/convoke
EnvironmentFile=-/etc/convoke.env
ExecStart=/usr/bin/node src/cli.js serve --label VPS --allow-host convoke-vps.your-tailnet.ts.net
Restart=on-failure
NoNewPrivileges=true
PrivateTmp=true

[Install]
WantedBy=multi-user.target
```

Put provider keys and channel tokens in `/etc/convoke.env` (mode 0600), for example `ANTHROPIC_API_KEY=...`
or the `CONVOKE_TELEGRAM_*` values below. `systemctl stop convoke` sends SIGTERM; Convoke stops running work,
records interrupted teammate runs so they show in Today's Brief, and removes its runtime descriptor.

## Docker

```dockerfile
FROM node:22-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends git ca-certificates && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY Convoke/package.json Convoke/package-lock.json ./
COPY Convoke/vendor ./vendor
RUN npm ci --omit=dev
COPY Convoke/ ./
ENV CONVOKE_HOME=/data
VOLUME /data
USER node
CMD ["node", "src/cli.js", "serve", "--label", "Docker"]
```

The container listens on its own loopback, so publish it through Tailscale inside the container or run it with
`--network host` and an SSH tunnel. Do not publish port 3789 with `-p`; the address would be reachable from
your LAN or the internet.

## While the laptop is closed

- Schedules, Git and CI triggers, webhooks, and Spaces run on the server.
- Tier 3 decisions wait in Today's Brief. Two-way channels (below) deliver Decision Cards to your phone; approve
  with two taps or reply with a rule.
- When the desktop or a paired phone reconnects, it reads the current Brief, runs, and decisions from the server
  right away.

## Two-way channels

Set these in the server's environment. Each bot dials out, so no public port is needed. A channel answers only
the owner ID in the configured chat and ignores everyone else.

| Channel | Variables |
| --- | --- |
| Telegram (long polling) | `CONVOKE_TELEGRAM_BOT_TOKEN`, `CONVOKE_TELEGRAM_CHAT_ID`, `CONVOKE_TELEGRAM_OWNER_ID` |
| Slack (Socket Mode) | `CONVOKE_SLACK_APP_TOKEN` (`xapp-`, `connections:write`), `CONVOKE_SLACK_BOT_TOKEN` (`xoxb-`, `chat:write`), `CONVOKE_SLACK_CHANNEL_ID`, `CONVOKE_SLACK_OWNER_ID` |
| Discord (gateway) | `CONVOKE_DISCORD_BOT_TOKEN`, `CONVOKE_DISCORD_CHANNEL_ID`, `CONVOKE_DISCORD_OWNER_ID` |

For Slack, enable Socket Mode and Interactivity, and subscribe to `message.im` (or `message.channels`) bot events.
For Discord, a direct-message channel with the bot works without the privileged Message Content intent; in a
server channel, enable that intent or the bot sees only button taps.

Decision Cards include a 600-character preview of the payload. Set `CONVOKE_CHANNEL_PAYLOAD=hidden` to send only
the title, destination, and question. Tapping **Approve…** returns a one-time **Confirm approve** button that expires
after ten minutes and is bound to the payload hash; if the draft changes, the approval is refused. **Revise** asks
for your next message as feedback; start it with `Remember:` to save it as a standing rule. Send `brief` for
today's summary and the pending cards. `GET /api/channels` reports which channels are connected; tokens and IDs
never leave the server.
