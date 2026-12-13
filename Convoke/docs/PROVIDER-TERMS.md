# Provider invocation, account policy, and credential boundaries

This document describes Convoke's implementation, not a legal determination. Provider terms, plan eligibility, and acceptable-use rules can change; users and distributors remain responsible for checking the terms that apply to their account and use case.

## Conservative account policy

- **Manual selection only.** Convoke does not rotate accounts when a quota is exhausted and does not pool personal subscriptions. Automatic routing chooses between configured providers, never between accounts within one provider to evade a limit.
- **Interactive use** continues through the official provider CLI, SDK, app-server, or ACP runtime selected in Settings.
- **Unattended Claude SDK use** requires `ANTHROPIC_API_KEY` or explicitly enabled Bedrock, Vertex, or Foundry billing. A personal Claude subscription instead uses the unmodified local `claude` CLI connection for scheduled or autonomous work.
- The unattended boundary is enforced in `src/provider-hub.js` and propagates through scheduled chats, goals, research, feature execution, scheduled discovery, and delegated subagents.

`canRunAutonomousTeammate(runtimeId, settings)` and `autonomousProviderProblem(runtime, env)` in `src/provider-capabilities.js` are the central policy helpers for future Teammate runs.

## Provider boundaries

| Provider | Execution and authentication | Usage / quota source | What Convoke must not do |
| --- | --- | --- | --- |
| **Anthropic / Claude** | Official Agent SDK or unmodified `claude` CLI. The provider owns its login and credential store. Interactive SDK use may use the profile selected by `CLAUDE_CONFIG_DIR`; unattended SDK use requires API-key/supported-cloud billing, while a personal subscription uses the official CLI. | Native: official SDK `get_usage` control request with `skipBehaviors: true`, which starts no model turn. CLI and fallback: the latest official `rate_limit_event` received during a Claude reply. | No reading or writing `~/.claude/.credentials.json`, no OAuth refresh-token exchange, no hard-coded OAuth client identity, and no direct calls to `api.anthropic.com/api/oauth/usage` from Convoke. |
| **OpenAI / Codex** | Official Codex app-server with its own sign-in and an isolated Convoke `CODEX_HOME`, or the unmodified Codex CLI. Account reads use `refreshToken: false`. | Official app-server account/rate-limit RPCs and rate-limit events pushed during replies. | No token scraping, account pooling, or automatic account switching. |
| **Google / Antigravity** | Official `agy acp --sandbox` or the official Antigravity ACP harness. Sign-in methods are selected explicitly; API-key and cloud settings are isolated from ambient provider variables. | Official Antigravity CLI usage reporting. ACP usage events are used for turn data where available. | No OAuth-token extraction, raw-completion proxy outside the official harness, or entitlement pooling. |
| **Cursor** | Official `@cursor/sdk` with `CURSOR_API_KEY` or the SDK's own credential store/login flow. CLI compatibility uses the official agent. | Per-run tokens and cost from the SDK. Whole-plan percentages come from an **unofficial endpoint** (see below), on by default. | No reading/decrypting the Cursor app or CLI sign-in (`state.vscdb`, keychain, `auth.json`), no conversion of access tokens into web cookies, and no `cursor.com/api/usage*` calls. |
| **OpenCode Go / Zen** | Official OpenCode CLI/server with its configured accounts. | Official OpenCode CLI `api experimental.usage.limits --standalone`. | No browser-cookie import or private web-session emulation. |
| **OpenRouter** | Official OpenCode integration and the user's OpenRouter API key exported by the official OpenCode CLI. | Public OpenRouter `GET /api/v1/key` endpoint with that API key; redirects are refused and reports exclude the key. | No account rotation or use of cookies/private endpoints. |

## Cursor plan quota uses an unofficial endpoint

Cursor documents no API for an individual plan's remaining quota. Following T3 Code, `src/native-quota.js` sends the user's SDK key (`CURSOR_API_KEY`, or the key saved by Convoke's Cursor SDK sign-in) to `api2.cursor.sh/auth/exchange_user_api_key`, then reads `aiserver.v1.DashboardService/GetCurrentPeriodUsage`. Both requests are read-only, refuse redirects, and are skipped for custom backends. CLI compatibility reads quota only when `CURSOR_API_KEY` is set.

Cursor's terms (last updated September 3, 2026) neither name nor authorize this use, and they restrict extracting data from the service. The endpoint can change or stop working without notice. **Settings → Agents & Routing → Cursor → Show plan quota in Usage** turns it off.

## Why Claude CLI fallback does not use a custom status-line script

Convoke's headless CLI runs use `claude -p` with settings sources disabled. A TUI `statusLine` command is therefore not a reliable collection mechanism, and adding one would execute a shell command for a quota meter. Instead, Convoke keeps the official structured `rate_limit_event` emitted by Claude Code. It is the noninteractive equivalent of the rate-limit data shown by the official status line. If no report exists, Usage explains that the user must run Claude once; it never manufactures a model turn merely to refresh the meter.

Native Claude refreshes use the official SDK control API. The API is currently marked experimental by Anthropic, so failures fall back to the last official report for the same configuration identity. Configuration identity is derived from executable/config paths, auth mode, and file modification metadata—not credential contents.

## Multi-user and remote access

Personal subscriptions should remain owner-only. Team sharing, phone access, webhooks, channels, and a headless host do not make one person's subscription eligible for other people's requests. Before allowing another person to trigger provider work, use an organization/team arrangement that explicitly permits it or separate credentials and billing for each user. Convoke cannot infer that eligibility from the presence of an API key.

Team mode enforces this. Invited members can read and post, but they cannot ask the host's agents until the host turns on **Settings → Team → Members may ask agents** and confirms that the provider accounts in use allow other people's requests. Until then, a conversation cannot be set to let members ask agents, and member requests are refused even in conversations that allowed it before. Turning the setting off blocks member requests immediately. Phone access remains owner-only because it pairs the host's own device. Future Spaces, two-way channels, and headless hosts must use the same check (`sharedAgentUse` in `src/team.js`).

## Verification

The Node suite includes regression checks that:

- native Claude usage uses the official SDK control request without a model turn;
- CLI fallback performs no credential-file or network access;
- Cursor whole-plan quota uses only the SDK key, creates no agent, and makes no request when turned off;
- unattended consumer-OAuth SDK runs are rejected before reaching a provider adapter;
- official CLI, interactive SDK, and API-billed unattended paths remain available;
- delegated work preserves the parent run's unattended policy;
- old account measurements are not exposed after a configuration identity change;
- no module in `src/`, `desktop/`, `public/`, or `plugins/` reads provider sign-in stores, renews provider tokens, or calls private usage endpoints. Claude's credential file is only checked for its modification time. The Agent Room OAuth server issues credentials for Convoke Spaces and has no provider client or outbound network access.
- Team members cannot start agent replies until the host confirms shared-use eligibility, and lose that ability as soon as the host withdraws it.
