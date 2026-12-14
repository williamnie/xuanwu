<div align="center">
  <img src="frontend/public/brand-turtles/turtle-guarding.png" width="128" alt="Xuanwu guardian turtle" />

# Xuanwu

**Run coding agents around the clock.**

Xuanwu is an always-on AI engineering control plane for running coding agents across projects,
providers, and sessions.

Give it an engineering goal and a permission boundary. Xuanwu turns the goal into tracked work,
keeps agents moving while you are away, recovers interrupted runs, inspects the actual results,
and brings you back only when human judgment is needed.

[简体中文](README.zh-CN.md) · [Roadmap](#roadmap) · [First delivery](docs/first-delivery.md) · [Architecture](docs/architecture/README.md) · [Latest release](https://github.com/williamnie/xuanwu/releases/latest)

[![Release](https://img.shields.io/github/v/release/williamnie/xuanwu?display_name=tag)](https://github.com/williamnie/xuanwu/releases/latest)
[![Release workflow](https://github.com/williamnie/xuanwu/actions/workflows/release.yml/badge.svg)](https://github.com/williamnie/xuanwu/actions/workflows/release.yml)
[![License: Apache-2.0](https://img.shields.io/badge/license-Apache--2.0-blue)](LICENSE)
[![Platforms](https://img.shields.io/badge/platform-macOS%20%7C%20Linux-0b7285)](#install-a-release)
</div>

> [!IMPORTANT]
> Xuanwu is open-source software distributed under the Apache License 2.0. Commercial use,
> modification, and redistribution are permitted subject to the license terms.
> See [License](#license).

## The simplest way to use Xuanwu

Turn what you would normally tell Codex into issues. Once the list is ready, say:

> I put 10 issues in Xuanwu. Start those ten now and handle the rest.

Xuanwu starts the exact issues you selected, sends them to coding agents, and keeps moving when it
can. If it gets stuck, it asks about the specific issue; reply normally and it continues.

First time here? [Install Xuanwu and its Skill](#install-xuanwu-and-its-skill), then speak normally.

## What happens while you are away

Coding agents can produce code. Xuanwu keeps the engineering work moving after you leave the
terminal:

- **Keeps work moving** — runs queued and dependency-aware work across multiple repositories.
- **Supervises long-running agents** — tracks every Run and Attempt instead of depending on a
  terminal window staying open.
- **Recovers interruptions** — resumes or retries failed sessions within bounded recovery budgets.
- **Knows when to ask** — continues safe work autonomously and raises Attention when requirements,
  credentials, approvals, or business decisions are missing.
- **Returns reviewable results** — preserves changed files, revisions, checks, Evidence, and
  Handoffs instead of accepting an agent's “done” message.

The control loop stays explicit:

<p align="center">
  <img src="docs/assets/xuanwu-control-plane.png" alt="Xuanwu control plane route map from Web UI, CLI, and IM channels through Runner Core and the Xuanwu Supervisor to Codex, Claude, Pi, Qoder, and authoritative state." />
</p>

## Trust without babysitting

An agent saying “done” is not the completion authority. The Supervisor inspects the actual Session
and workspace facts, keeps recoverable work moving, and records whether the Work is complete,
failed, or needs a person. Evidence and Handoffs make the result reviewable without forcing you to
watch every turn.

## What it does

- **Work and Run control** — turn goals into project-bound Work, track every Run and Attempt,
  and keep project, working directory, provider, permissions, and dependencies explicit.
- **Unattended orchestration** — schedule recurring work, standing orders, heartbeats, and
  dependency-aware queues so work can continue without an open terminal.
- **Supervision and recovery** — resume or retry within bounded budgets, avoid replaying known
  side effects, and escalate to Attention when human input is required.
- **Actual-result review** — preserve test, lint, build, Git, HTTP, browser, approval, and Handoff
  facts when the workflow produces them, without treating model text as proof.
- **Provider-neutral execution** — route Work through a common Run/Attempt lifecycle instead of
  coupling project state to one coding agent.
- **Auditable delivery** — changed files, revisions, evidence, approvals, notifications, and
  release/PR actions converge into a Handoff rather than a model-generated success message.
- **Controlled deployment** — the control plane and SQLite authority run on a machine you control.
  A Web Gateway, Runner Core, and Agentic Worker are isolated OS processes in release installs.

## Provider support

Current releases register four coding-agent providers. The provider catalog only makes an enabled,
ready provider available for new Work; support labels describe real acceptance status, not merely
the presence of adapter code.

| Provider | Status | Notes |
| --- | --- | --- |
| Codex | **Tested** | Default full-featured provider; real execution, session, recovery, interrupt, and delivery paths have been exercised. |
| Claude / Claude Code | **Preview — not live-tested** | Reuses local Claude Code login, settings, and sessions, with explicit SDK authentication also available. Automated coverage exists, but the real-account end-to-end path has not completed live acceptance. |
| Pi Coding Agent | **Preview** | RPC-based execution with session read/resume, interrupt, model discovery, and in-session model switching. The release includes the Xuanwu policy extension, but the provider remains preview while broader live use is evaluated. |
| Qoder | **Preview** | SDK 1.0.32 with its paired CLI 1.1.40, session create/list/read/resume, interrupt, approvals, and model discovery. Real-account acceptance exists, but the integration and redistribution boundary remain preview. |

Codex sessions without an explicit title can be named automatically with one LLM call using the
Supervisor's configured model. Titles follow `MMDD｜Type｜Topic`, with categories and topics in
the selected application language (Chinese or English), using the creation date in the backend's
dynamically detected system time zone, without depending on an open browser.
User titles are preserved and naming failures do not block execution.
See [Codex integration](docs/codex-integration.md) for the naming rules and API option.

## Roadmap

In Settings → Notifications & connections → Contact & notifications, choose a primary
contact conversation from your configured Feishu or Telegram defaults. Personal notices,
reminders and briefs use that explicit target; existing notifications and project/conversation
routes remain in place until you choose one. Receiving notifications does not grant approval
authority: enable text approvals separately by returning the one-time binding command in the
selected private chat. Cards and pending summaries share per-item, per-destination delivery
deduplication, and queued messages are not reported as delivered.
If no scheduled brief can run, capped notifications resume on the next local day under
the current budget and any valid work schedule. A schedule with no workdays also uses this
next-day fallback instead of holding notifications indefinitely. Questions such as “绑定玄武 是什么”
remain normal chat; only a complete binding token is treated as a binding command.

Xuanwu is evolving toward a provider-neutral, remotely operable control plane for always-on
engineering work.

| Stage | Focus | What it unlocks |
| --- | --- | --- |
| Available | Tested Codex execution plus persistent Work/Run supervision, recovery, Attention, Evidence, and Handoff | Run long-lived engineering work across projects from one control plane |
| Available | Telegram IM | The adapter, long polling, strict source allowlists, conversations, notifications, project selection, and inline actions passed real-bot acceptance and are deployed locally |
| Preview | Claude, Pi Coding Agent, and Qoder execution providers | Evaluate multiple coding agents through the same Work/Run lifecycle while their live acceptance continues |
| Planned | More coding-agent providers, including Kimi Code, zcode, and OpenCode | Choose from a broader agent ecosystem without changing the Work/Run lifecycle |
| Later | More IM channels and richer provider routing | Operate Xuanwu from more places and route work by capability, availability, and policy |

Roadmap items describe direction, not release commitments. A capability is marked available only
after its execution, recovery, and delivery paths pass the required real integration acceptance.

## Current status

Xuanwu is in active development. `v0.2.x` is intended for trusted individual developers and
small teams running it on machines they control. “Always-on” describes the daemon, scheduler, and
recovery model; it is not an availability SLA and still depends on the host and configured provider
being online. Xuanwu is not a hardened multi-tenant boundary, and the Web UI should not be exposed
directly to the public internet.

The GitHub repository, release assets, binary, CLI, Skill, environment variables, service names,
and default state directories all use **Xuanwu**: the command is `xuanwu`, and environment
variables use the `XUANWU_*` prefix.

Codex Runs using turn telemetry store only normalized terminal, error, approval, interruption,
and usage facts in `issue.log` by default. To troubleshoot provider traffic, set
`XUANWU_RUN_LOG_DEBUG=1` in the Runner Core process environment before starting or reattaching
the Run. The setting is captured when the event sink is created. It restores the previous debug
logging pipeline, including its existing chunking, sampling, budgets, and artifact handling.
Unset it or use any value other than `1` to return subsequent event sinks to fact-only logging.
The per-Issue debug setting alone does not enable Codex process persistence. Claude keeps its
existing per-Issue logging behavior. Pre-migration Codex Runs already pinned to legacy readers
retain their original logging for compatibility until they finish.

## Install Xuanwu and its Skill

Xuanwu ships with an issue-management Skill. Once installed, Codex or Claude Code can register
projects, create and start issues, inspect their status, and handle retries or cancellation for
you. Xuanwu then dispatches each issue to the configured coding-agent provider.

### Let your agent install everything (recommended)

Send this one line to Codex or Claude Code:

```text
Install Xuanwu by following https://github.com/williamnie/xuanwu/blob/main/docs/agent-install.md
```

[That guide](docs/agent-install.md) is written for the agent. It covers the pre-install checks, the
install command, how to tell whether it worked, signing you in to the browser, and what to do with
common errors. The agent installs the Xuanwu Skill for itself and never reads or repeats your
access token. Expect it to ask once for permission to run the installer outside its sandbox: the
installer downloads the release and registers user-level background services.

### Install only the Skill from a cloned repository

```bash
./scripts/install-agent-skill.sh codex   # Install for Codex
./scripts/install-agent-skill.sh claude  # Install for Claude Code
./scripts/install-agent-skill.sh all     # Install for both
```

The default targets are `${CODEX_HOME:-$HOME/.codex}/skills/xuanwu` for Codex and
`$HOME/.claude/skills/xuanwu` for Claude Code. Verify the installed entrypoint:

```bash
test -f "${CODEX_HOME:-$HOME/.codex}/skills/xuanwu/SKILL.md"
```

Binary releases bundle the matching Skill and install it for Codex by default. Set
`XUANWU_AGENT_SKILL_TARGET=claude`, `all`, or `none` before installation to choose Claude Code,
both agents, or no Skill. Custom roots can be provided through `XUANWU_CODEX_SKILLS_DIR` and
`XUANWU_CLAUDE_SKILLS_DIR`. The Skill is available to the coding agent on its next turn or session.

Installing the Xuanwu Skill in Claude Code is separate from selecting Claude as Xuanwu's execution
provider. The Skill integration does not change the Claude provider's **not live-tested** status above.

You can then speak normally: `I put 10 issues in Xuanwu. Start those ten now and handle the rest.`

## Install a release

### Prerequisites

- macOS or Linux on ARM64 or x86_64;
- `curl`, `tar`, and a user-level `launchd` or `systemd` session. On Linux the installer enables
  user linger so Xuanwu keeps running after you log out; where that needs root, it prints
  `sudo loginctl enable-linger $USER` for you to run once and finishes the install anyway.

Optional: the [Codex CLI](https://developers.openai.com/codex/cli/) (signed in). With it, the assistant
reuses your ChatGPT login and you can run Codex sessions; without it, sign in with a ChatGPT / Claude
subscription or an API key during onboarding. Node.js is only needed for the optional Qoder agent.
The DingTalk and Feishu sources need their own CLIs (`dws`, `lark-cli`); onboarding links to them.

The installer downloads the matching release artifact, verifies its SHA-256 checksum, installs the
Xuanwu Skill for Codex by default, and registers the Web Gateway, Runner Core, and Agentic Worker as
user services. Public-repository releases also publish GitHub provenance attestations, which the
installer verifies when available:

```bash
export XUANWU_ADDR=127.0.0.1:3008
curl -fsSL https://raw.githubusercontent.com/williamnie/xuanwu/main/scripts/install-release.sh | bash
```

When run in a terminal, the installer opens Xuanwu in your browser and signs you in. Any time later:

```bash
xuanwu open          # opens the browser, already signed in
xuanwu open --print  # prints the sign-in link, e.g. to use from another machine over an SSH tunnel
```

The link carries the access token in its `#fragment` (never sent to the server); the page stores it
and removes it from the address bar. Treat the link like a password. Onboarding then walks you
through connecting a model, your projects and your messages.

```bash
xuanwu-daemon status
xuanwu-daemon doctor
```

Default installation paths:

```text
binary   ~/.local/bin/xuanwu
state    ~/.local/state/xuanwu
database ~/.local/state/xuanwu/runner.db
token    ~/.local/state/xuanwu/auth_token (mode 0600)
```

On a fresh interactive installation, the installer prints the generated Remote access token once.
It is never printed again during restart or upgrade. To read it later on the server:

```bash
cat ~/.local/state/xuanwu/auth_token
```

For a macOS source deployment installed into launchd with `./deploy.sh`, use the separate default path:

```bash
cat "$HOME/Library/Application Support/xuanwu-bun-live/state/auth_token"
```

Custom deployments should follow `XUANWU_AUTH_TOKEN_FILE` or `XUANWU_STATE_DIR`.

The first browser visit opens a connection page where you save this token locally. After signing in,
use **Settings → Advanced → Runtime → Remote access token** to rotate it. Rotation invalidates the old
token immediately and reveals the replacement once. If `XUANWU_AUTH_TOKEN` manages the credential,
rotation remains a deployment-environment operation and is disabled in the UI.

To use another address, state directory, Codex executable, or Claude provider, review
[`scripts/install-release.sh --help`](scripts/install-release.sh) and the
[provider settings guide](docs/provider-settings.md). For LAN or remote access, keep bearer
authentication enabled and put TLS or an SSH tunnel in front of the service.

See [release, upgrade, and rollback](docs/runbooks/release-upgrade-rollback.md) and
[backup and restore](docs/backup-restore.md) before operating important state.

## Run from source

Prerequisites: [Bun](https://bun.sh/), Node.js/npm, Git, and an authenticated Codex CLI.

```bash
git clone https://github.com/williamnie/xuanwu.git
cd xuanwu
./dev.sh
```

`dev.sh` installs missing backend/frontend dependencies, starts the Bun API on
`127.0.0.1:3569`, and starts Vite on <http://127.0.0.1:3568/>. It is a foreground development
command; stopping the terminal stops both processes.

For a source-built macOS background service:

```bash
./deploy.sh
```

The canonical development and operational commands live in the
[architecture index](docs/architecture/README.md) and [runbooks](docs/runbooks/).

## Remote nodes (preview)

By default Xuanwu only drives projects and coding tools on the machine it runs on. Run the
agent side on another machine and its projects and Codex / Claude / Pi / Qoder become
available to the same Xuanwu:

1. In **Settings → Projects → Remote nodes**, add a node and copy the start command (the
   token is shown once).
2. On the node (with `xuanwu` installed and its coding tools signed in), run:

   ```bash
   XUANWU_NODE_TOKEN=<token> xuanwu node --hub http://<xuanwu-address> --root ~/code
   ```

   `--root` may repeat and limits where Xuanwu may run agents; with none, every project is
   refused. `--max-parallel` sets how many tasks the node runs at once (default 1). For a
   long-running node use `xuanwu node install ... --start`, which registers a systemd /
   launchd service that starts at boot and restarts on exit; its settings, token included,
   go to `~/.xuanwu/node.json` with mode 0600.
3. When adding a project, pick its **location** and enter the path on the node.

Nodes connect out to Xuanwu (SSE down, HTTP up), so Xuanwu never needs to reach them. Tasks,
logs and state stay in Xuanwu's database, and **the hub verifies all work**: it collects git
evidence through read-only git on the node, reads the session summary there, and retries on
the same node or continues the same session as acceptance decides, unattended. The hub and
every node have their own concurrency slots. After a hub or node restart, runs still going
on the node are reattached and runs the node lost are closed at once.

When a human review asks for changes, the task continues in the original session on its node,
and the chat page can start and continue sessions on remote projects; approval requests from a
node session appear in the hub's UI and Feishu notifications and are resolved on that node.

The preview targets LAN / Tailscale and is not hardened for the public internet; the UI warns
when a node connects from a non-private address or runs a different version than the hub. See
the [remote node design](docs/design/remote-agent-plan.md).

## Runtime resource limits

Core uses indexed status reads and batch-local event projection dictionaries. Projection work
checks its time budget between rows; MCP and Git subprocess work has bounded concurrency,
output and deadlines. SQLite statements themselves remain synchronous.

Guardian inbox health checks and FIFO consumption use an active-event partial index, so
consumed audit history does not add work to these queries. Consumption reads at most 50 events
per default batch, yields between batches, and processes at most 250 events per cycle. Excess
events remain pending for the next cycle; `guardianDecisions.truncated=1` indicates a remaining
backlog at the cycle limit. The existing watchdog interval and stale-event threshold are unchanged.
See the [Guardian inbox operations notes](docs/runbooks/guardian-inbox.md) for verification and
historical-data retention boundaries.

Slow SSE consumers are disconnected when their response queue exceeds 1 MiB; clients should
reconnect and reload the current snapshot. Run log persistence is asynchronous and ordered,
with a 32 MiB / 1,024-entry queue per Run; a queue or write failure is surfaced during Run
completion. Session metadata reads skip transcripts. Pi history pages and Pi/Claude full
history reads enforce explicit resource limits rather than silently returning truncated
history. Slow SQL logs include timestamps, process IDs and redacted call stacks.

## Verify a checkout

```bash
cd backend-ts && bun test --timeout 60000
cd ../frontend && npm run lint && npm run build
cd .. && node scripts/repository-hygiene-audit.mjs --json
```

The six deterministic, isolated Golden Journey fixtures can be replayed with:

```bash
bun scripts/run-golden-journeys.ts
```

Fixtures do not prove that a real provider account, external connector, browser session, or
production deployment is healthy. Live acceptance must be performed separately with the
required credentials and environment.

## Security

Xuanwu can execute tools and modify repositories on the host machine. Treat every provider,
connector, skill, MCP server, and project instruction as part of your trusted computing base.
Use a dedicated OS account when appropriate, review permission and approval policies, keep
tokens out of issues/logs/screenshots, and never expose the service without authentication.

Please report vulnerabilities privately as described in [SECURITY.md](SECURITY.md).

## License

Xuanwu is open-source software distributed under the [Apache License 2.0](LICENSE). You may use,
modify, and distribute it, including for commercial purposes, subject to the license terms.
Redistributions must retain the required license and attribution notices, including
[LICENSE](LICENSE) and [NOTICE](NOTICE) where applicable.

## Claude native terminal (herdr, preview)

Switch Claude to "herdr native terminal" in Settings → AI connections (per hub and per node,
applied immediately) to run interactive Claude in a herdr terminal. Install herdr and the
Claude CLI on the execution node; Xuanwu starts and supervises its own herdr session (`xuanwu`).
The SDK remains the default. See [setup and limitations](docs/claude-herdr.md).
