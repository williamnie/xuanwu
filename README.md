<div align="center">
  <img src="frontend/public/brand-turtles/turtle-guarding.png" width="128" alt="Xuanwu guardian turtle" />

# Xuanwu

**A personal agent for engineers.**

Xuanwu watches what lands on your plate: colleagues asking for things in DingTalk or Feishu, a
sentence you tell it, the Codex and Claude sessions you have open. It remembers what is worth
remembering, drafts the replies, and hands coding, debugging, and deployment work to coding
agents. When a job is done, Xuanwu first checks the result against what was actually asked, then
tells you in one plain sentence. It interrupts you only when a decision is really yours.

[简体中文](README.zh-CN.md) · [How it works](#how-it-works) · [Install](#install-xuanwu-and-its-skill) · [Architecture](docs/architecture/README.md) · [Latest release](https://github.com/williamnie/xuanwu/releases/latest)

[![Release](https://img.shields.io/github/v/release/williamnie/xuanwu?display_name=tag)](https://github.com/williamnie/xuanwu/releases/latest)
[![Release workflow](https://github.com/williamnie/xuanwu/actions/workflows/release.yml/badge.svg)](https://github.com/williamnie/xuanwu/actions/workflows/release.yml)
[![License: Apache-2.0](https://img.shields.io/badge/license-Apache--2.0-blue)](LICENSE)
[![Platforms](https://img.shields.io/badge/platform-macOS%20%7C%20Linux-0b7285)](#install-a-release)
</div>

> [!IMPORTANT]
> Xuanwu is open-source software distributed under the Apache License 2.0. Commercial use,
> modification, and redistribution are permitted subject to the license terms.
> See [License](#license).

## An example

> A colleague, Lin, messages you on DingTalk: "Could you push the website's new commits to dev?"

1. Xuanwu reads the conversation, sees a deployment it can start now, and files it under a matter.
2. The desktop pet pops up (or your phone gets a push): "Lin wants the new website commits on dev.
   I'll merge and deploy, then let Lin know."
3. You click **OK**, or answer "hold off" or "look into it first".
4. A coding agent merges and deploys. Xuanwu checks against Lin's original request that the change
   really is on dev; a run that did not get there does not count as done.
5. A purely factual reply such as "deployed to dev" can go out for you in a one-to-one chat. Every
   other reply stays a draft until you decide to send it.

Work keeps moving while you are away from the keyboard. When you come back you see results, not a
pile of cards waiting for approval.

## How it works

```mermaid
flowchart LR
  subgraph IN["What comes in"]
    direction TB
    A1["DingTalk / Feishu messages"]
    A2["Something you say<br/>(text, voice, share sheet)"]
    A3["Schedules"]
    A4["Your own<br/>Codex / Claude sessions"]
  end

  subgraph BRAIN["Xuanwu main Pi"]
    direction TB
    B1["Triage: ignore / remember / remind<br/>draft reply / create task / run skill"]
    B2["Matter<br/>keeps the requester's words and done criteria"]
    B3["Close-out check<br/>is it really done as asked?"]
    B1 --> B2 --> B3
  end

  subgraph HANDS["Execution"]
    direction TB
    C1["Coding agents<br/>Codex · Claude · agy · Pi · Qoder"]
    C2["Business skills<br/>deploys, device control, ..."]
    C3["Pi's own tools<br/>search, read web pages and files"]
  end

  subgraph OUT["Where you see it"]
    direction TB
    D1["Mobile app"]
    D2["Desktop pet (macOS)"]
    D3["Web"]
    D4["Feishu / Telegram<br/>morning and evening briefs"]
  end

  IN --> B1
  B2 --> HANDS
  HANDS -- results and evidence --> B3
  B3 --> OUT
  OUT -- OK / change it / skip --> B2
```

- **Matters are the center.** A matter can start from a message, something you say, or a schedule,
  and links the related tasks, drafts, and external state. It does not have to belong to a project:
  researching a GitHub repo, comparing laptops, or controlling a device at home are matters too.
- **One main Pi sees the whole picture.** It decides whether a matter should reach you now, go into
  a brief, or be handled quietly. Drafts follow the facts and are rewritten or withdrawn when the
  facts change.
- **Engineering work goes to coding agents.** Each task is bound to a project, a working directory,
  and permissions. Every run is tracked; interrupted runs are resumed or retried within a bounded
  budget. Acceptance looks at real changes, tests, and deployments, never at an agent saying "done".
- **It learns how you work.** If you already handled something yourself, Xuanwu closes the card and
  records that it was too slow, not that you said no. Drafts you edit and calls you correct become
  preferences.

## Where you use it

| Surface | What it is for |
| --- | --- |
| Mobile app (Flutter) | One main conversation plus decision cards; voice input and read-aloud, share sheet, send a draft straight from the notification. Check the [release assets](https://github.com/williamnie/xuanwu/releases/latest) for the Android APK or [build it from source](mobile/README.md). **LAN only. Keep the phone and hub on the same local network.** Push notifications use Firebase Cloud Messaging (FCM). Enable Google Services Framework and Google Play services on the phone and [configure FCM on the hub](mobile/README.md). |
| Desktop pet (macOS) | Pops up in a corner of the screen when something needs you; click OK or type a sentence to hand it off. Phone pushes pause while you are at the computer. [Download for Apple silicon](https://github.com/williamnie/xuanwu/releases/latest). See [`desktop/pet/`](desktop/pet/README.md). |
| Web | Main conversation, matters, tasks and run details, settings, and onboarding. |
| Feishu / Telegram | Pick one primary chat for proactive messages, reminders, and briefs. Text approvals need a one-time binding from you in a direct chat. |
| Xuanwu Skill in Codex / Claude Code | Create, start, and check tasks from the coding agent you already use. |

Message sources currently supported: DingTalk and Feishu. Each uses its own command-line tool,
`dws` or `lark-cli`, which onboarding can install for you; see [Third-party software](#third-party-software).

## What it may do on its own

- **Replies to other people are drafts by default.** Only purely factual notices in one-to-one chats
  (deployed, fixed, version numbers, and the like) are sent for you. Nothing goes to group chats;
  nothing with a question, promise, apology, or judgment; nothing during your rest hours; at most 20
  a day. Every sent notice is recorded on its matter, where you can see and correct it.
- **What you ask for in your own conversation runs directly; high-risk actions Xuanwu starts on its
  own still ask first.**
- **Production, money, outbound messages, and unclear tasks** are shown to you before work starts,
  even when they could start right away.
- Skills run only their declared commands and parameters, and editing a skill revokes its approval.

## Coding agent support

| Provider | Status | Notes |
| --- | --- | --- |
| Codex | **Tested** | Default execution provider; real execution, sessions, recovery, interruption, and delivery have been tested. |
| Claude / Claude Code | **Tested** | Reuses the local Claude Code login, settings, and sessions. Both the default SDK mode and the herdr native-terminal mode have completed tasks on a real account, including multi-run sessions and cancellation. |
| Antigravity CLI (`agy`) | **Preview** | Google's coding agent; reuses the local `agy` login and sessions. Session create/read/resume, interruption, approvals, and model discovery. Only one real task completed so far; the rest is covered by automated tests. |
| Pi Coding Agent | **Preview** | Runs over RPC with session read/resume, interruption, model discovery, and in-session model switching. |
| Qoder | **Preview** | Session create/read/resume, interruption, approvals, and model discovery; no real task has completed yet, and integration and redistribution boundaries remain in preview. |

Coding agents can run on the machine that hosts Xuanwu or on [remote nodes](#remote-nodes-preview).

## Current status

In Xuanwu v0.4.0, matters, the main Pi, close-out checks,
general (non-project) errands, voice and share-sheet input, and sending factual notices on DingTalk
are live, and Web and the app now center on one main conversation plus matter cards.

Xuanwu is meant for individual developers running it on machines they trust. “Always-on” describes
the daemon, scheduler, and recovery model; it is not an availability SLA and still depends on the
host and the configured model services being online. Xuanwu is not a hardened multi-tenant boundary,
and the Web UI should not be exposed directly to the public internet.

The GitHub repository, release assets, binary, CLI, Skill, environment variables, service names,
and default state directories all use **Xuanwu**: the command is `xuanwu`, and environment
variables use the `XUANWU_*` prefix. The assistant is called Xuanwu by default and can be renamed
in settings.

Codex Runs using turn telemetry store only normalized terminal, error, approval, interruption,
and usage facts in `issue.log` by default. To troubleshoot provider traffic, set
`XUANWU_RUN_LOG_DEBUG=1` in the Runner Core process environment before starting or reattaching
the Run. The setting is captured when the event sink is created. It restores the previous debug
logging pipeline, including its existing chunking, sampling, budgets, and artifact handling.
Unset it or use any value other than `1` to return subsequent event sinks to fact-only logging.
The per-Issue debug setting alone does not enable Codex process persistence. Claude keeps its
existing per-Issue logging behavior. Pre-migration Codex Runs already pinned to legacy readers
retain their original logging for compatibility until they finish.

## Skills for Xuanwu

Manage Xuanwu's own skill library in **Settings → Advanced → Skills**, or just ask in the
conversation to install, use, update, roll back, or remove a skill. Skills can come from a Git
repository, a local directory, or be written in place, with project and instance scopes. To connect
a device or an outside service, send Xuanwu its CLI documentation: it drafts a skill, you approve it
once, and from then on a sentence or a schedule can call it. See the [skills guide](docs/skills.md).

## Third-party software

Xuanwu receives messages and runs coding work by calling other command-line tools. **By default
the installer installs only Xuanwu itself.** Add the tools the features you use need. `dws`,
`lark-cli`, and herdr have a one-click install; the rest you install yourself:

| Software | When you need it | Install | Sign in |
| --- | --- | --- | --- |
| [`dws`](https://github.com/DingTalk-Real-AI/dingtalk-workspace-cli) (DingTalk CLI) | Receiving DingTalk messages and replying as you | `npm install -g dingtalk-workspace-cli` | Authorize from inside Xuanwu; your DingTalk organization's admin must allow access |
| [`lark-cli`](https://github.com/larksuite/cli) (Feishu CLI) | Receiving Feishu messages and replying as you; not needed if you only use the Feishu bot as a contact channel | `npx @larksuite/cli@latest install` | Authorize from inside Xuanwu, which walks you through creating a Feishu app |
| [Codex CLI](https://developers.openai.com/codex/cli/) | Running tasks with Codex (the default) | `npm install -g @openai/codex` | `codex login` |
| [Claude Code CLI](https://code.claude.com/docs/en/setup) | Required for herdr mode. The default SDK mode bundles its own executable; the CLI is handy for signing in with a subscription | `curl -fsSL https://claude.ai/install.sh \| bash` | `claude auth login` |
| [herdr](https://herdr.dev/docs/install/) 0.9.5 or newer | Only when you switch Claude to [native terminal mode](#claude-native-terminal-herdr) | `curl -fsSL https://herdr.dev/install.sh \| sh` | None |
| [Antigravity CLI](https://antigravity.google/docs/cli/install) (`agy`) | Only for running tasks with agy | `curl -fsSL https://antigravity.google/cli/install.sh \| bash` | Run `agy` and sign in with Google |
| [Pi CLI](https://github.com/earendil-works/pi) | Only for running coding tasks with Pi; the Pi behind the Xuanwu assistant is built in | `npm install -g @earendil-works/pi-coding-agent` | Inside `pi` |
| Node.js / npm | The tools above installed with `npm` / `npx`, and Qoder (bundled, but runs on Node.js) | [nodejs.org](https://nodejs.org/) | None |
| Git | Project tasks and checking changes | Your system package manager | None |

- **One-click install.** Pick any of three ways. An agent installing Xuanwu for you asks which tools
  you want first. If you run the install command yourself, put
  `XUANWU_INSTALL_TOOLS=dws,lark-cli,herdr` (or `all`) before `bash`. Or tick them in the first step
  of onboarding. To add one later, use Settings → Source plugins for `dws` and `lark-cli`, and
  Settings → AI connections (in herdr mode) for herdr, on remote nodes too. Everything goes into `~/.local` with no admin
  rights, from each tool's official install script or npm package. `lark-cli` needs Node.js first.
- **Install them on the machine that does the work.** The messaging CLIs go on the Xuanwu host.
  Codex, Claude, agy, Pi, and herdr go wherever tasks run, which is the node if you use
  [remote nodes](#remote-nodes-preview).
- **Tools you install yourself are best installed before Xuanwu.** The background services use the
  `PATH` of the terminal you installed Xuanwu from, plus `~/.local/bin`. Xuanwu will not find a tool
  you add later in any other new directory:
  rerun the Xuanwu install command from a terminal where the tool works. Your data is kept.

## Install Xuanwu and its Skill

Xuanwu ships with an issue-management Skill. Once installed, Codex or Claude Code can register
projects, create and start issues, inspect their status, and handle retries or cancellation for
you. Xuanwu then dispatches each issue to the configured coding-agent provider.

### Let your agent install everything (recommended)

Send this one line to Codex or Claude Code:

```text
Install Xuanwu by following https://github.com/williamnie/xuanwu/blob/main/docs/agent-install.md
```

[That guide](docs/agent-install.md) is written for the agent. It covers the pre-install checks, telling
you up front what gets installed and asking whether you want the DingTalk, Feishu, and herdr tools,
the install command, how to tell whether it worked, signing you in to the browser, and what to do with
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
provider. Installing the Skill does not change which agent runs your tasks.

You can then speak normally: `I put 10 issues in Xuanwu. Start those ten now and handle the rest.`

## Install a release

### Prerequisites

- macOS or Linux on ARM64 or x86_64;
- `curl`, `tar`, and a user-level `launchd` or `systemd` session. On Linux the installer enables
  user linger so Xuanwu keeps running after you log out; where that needs root, it prints
  `sudo loginctl enable-linger $USER` for you to run once and finishes the install anyway.

Optional: the [Codex CLI](https://developers.openai.com/codex/cli/) (signed in). With it, the assistant
reuses your ChatGPT login and you can run Codex sessions; without it, sign in with a ChatGPT / Claude
subscription or an API key during onboarding. DingTalk, Feishu, the Claude native terminal, and some
other features need more tools, which the installer can add for you; see
[Third-party software](#third-party-software).

### New hub and worker releases

For a release with `storage_compatibility: core-home`, run this command to install the hub and
enable automatic startup. Run it again to upgrade.

```bash
curl -fsSL https://raw.githubusercontent.com/williamnie/xuanwu/main/scripts/install-release.sh | bash
```

Open http://127.0.0.1:3570 and run `~/.xuanwu/core-release/app/xuanwu code` for a sign-in code.
On a worker-only computer, replace the final `| bash` with
`| XUANWU_PAIR='pairing URI' bash -s -- node` using the private URI from Devices.
Subsequent upgrades remember the pairing.

Upgrades stop the service and save the previous program, service configuration and full data
directory in `~/.xuanwu/core-release/previous`. Keep this backup private. It contains credentials.
If startup or connection fails, the installer rolls back automatically.
Run `bash ~/.xuanwu/core-release/app/install-release.sh uninstall` to remove the service and program.
Backups and data under `~/.xuanwu/core-home` (hub) or `~/.xuanwu/core-node` (worker) remain.

When switching from v0.4.x, confirm the prompt to stop and disable the old services.
The old program and data stay in place. Data is not imported automatically. Pair devices again.
To switch back, disconnect DingTalk in the new hub, then run
`bash ~/.xuanwu/core-release/app/install-release.sh restore-old` to uninstall the new program and restore the old services.

### Legacy releases (v0.4.x)

The installer downloads the matching release artifact, verifies its SHA-256 checksum, installs the
Xuanwu Skill for Codex by default, and registers the Web Gateway, Runner Core, and Agentic Worker as
user services. Public-repository releases also publish GitHub provenance attestations, which the
installer verifies when available:

```bash
export XUANWU_ADDR=127.0.0.1:3008
curl -fsSL https://raw.githubusercontent.com/williamnie/xuanwu/main/scripts/install-release.sh | XUANWU_VERSION=v0.4.5 bash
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

Prerequisites: [Bun](https://bun.sh/), Node.js/npm, Git, and an authenticated Codex CLI. DingTalk,
Feishu, and herdr also need their [third-party software](#third-party-software).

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
agent side on another machine and its projects and Codex / Claude / agy / Pi / Qoder become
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

## Claude native terminal (herdr)

Switch Claude to "herdr native terminal" in Settings → AI connections (per hub and per node,
applied immediately) to run interactive Claude in a herdr terminal. Install herdr 0.9.5 or
newer and the Claude CLI on the execution node ([commands](#third-party-software)); Xuanwu starts
and supervises its own herdr session (`xuanwu`). The SDK remains the default. See [setup and limitations](docs/claude-herdr.md).
