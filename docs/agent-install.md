# Install Xuanwu — instructions for the coding agent

You are a coding agent (Codex, Claude Code, or similar) and a person asked you to install Xuanwu
on this machine. Follow these steps in order. Talk to the person in the language they used with
you. Keep your messages short and free of jargon: they may not be a developer.

What gets installed: one `xuanwu` binary plus three user-level background services (Web, Core,
Agentic Worker) registered with `launchd` (macOS) or `systemd --user` (Linux). Data lives in
`~/.local/state/xuanwu`. Nothing is installed system-wide and no `sudo` is needed.

Xuanwu also relies on a few third-party tools for DingTalk, Feishu, and the Claude terminal. Tell
the person about them **before** you install anything, and install the ones they pick in the same
step ([step 2](#2-tell-the-person-what-will-be-installed)).

## Rules

- **Never read, print, or copy the access token.** Do not `cat` the token file, and do not
  print the sign-in link from `xuanwu open`: that link contains the token. The installer and
  these steps never need you to see it.
- Do not use `sudo`, edit shell startup files (`~/.zshrc`, `~/.bashrc`, …), or install other
  software without asking the person first.
- Do not set `XUANWU_VERIFY_ATTESTATION=skip` or work around a checksum failure.
- Do not change configuration that has nothing to do with Xuanwu.
- If a step fails and the table below does not cover it, stop and report the exact error line.
  Do not guess at fixes.

## 1. Check first (read only)

```bash
uname -s; uname -m
command -v curl tar
~/.local/bin/xuanwu --version 2>/dev/null || echo "not installed"
curl -fsS http://127.0.0.1:3008/health 2>/dev/null || echo "port 3008 free"
command -v codex node claude 2>/dev/null || true
for tool in dws lark-cli herdr; do PATH="$PATH:$HOME/.local/bin" command -v "$tool" || echo "$tool missing"; done
curl -fsS https://api.github.com/repos/williamnie/xuanwu/releases/latest 2>/dev/null | grep '"tag_name"'
curl -fsSI https://raw.githubusercontent.com/williamnie/xuanwu/main/scripts/install-release.sh >/dev/null && echo "installer reachable"
```

- Supported: macOS or Linux, on arm64/aarch64 or x86_64. Anything else: stop and tell the person.
- `xuanwu --version` prints a version: Xuanwu is **already installed**. Do not reinstall. Run
  `~/.local/bin/xuanwu-update check`, tell the person the current and latest versions, and ask
  whether they want to upgrade.
- Port 3008 answers but Xuanwu is not installed: another program uses it. Use
  `XUANWU_ADDR=127.0.0.1:3018` (or another free port) in step 3 and mention it in your report.
- The installer URL is not reachable: stop. The repository may not be public yet, or the network
  blocks GitHub. Tell the person.
- `codex`, `node`, and `claude` are optional. Without Codex, the person signs in with a ChatGPT or
  Claude subscription or an API key in the browser later. `node` is needed for `lark-cli` and the
  Qoder agent.

## 2. Tell the person what will be installed

Before running the installer, send one short message that covers both points, then wait for the
answer:

1. Xuanwu itself: about 170 MB, in their user folder, three background services, no `sudo`.
2. These optional tools. Say which are already installed, and ask which of the others they want:

| Tool | Offer it if they | Good to know |
| --- | --- | --- |
| `dws` | use DingTalk and want Xuanwu to receive their messages and reply as them | Their company admin has to allow access. |
| `lark-cli` | use Feishu and want the same | Needs Node.js. If `node` is missing, say so and ask whether to install Node.js first. |
| `herdr` | use Claude Code and want to take over its terminal at any time | Needs Claude Code, installed and signed in. Without herdr, Claude still works through the built-in SDK mode. |

- Offer only what is missing. If they already told you what they use, suggest the matching tools
  instead of asking from scratch. "None for now" is fine: the setup page in the browser offers the
  same tools again.
- Codex CLI and Claude Code are the agents that do the coding work. If neither is installed, mention
  it, and install one only if they ask.
- These tools need a Xuanwu release **newer than v0.2.15**. If the latest release from step 1 is
  v0.2.15 or older, do not offer them. Tell the person that DingTalk, Feishu, and herdr support
  arrives with the next release.

## 3. Install

This step downloads from GitHub, writes under `~/.local` and `~/Library/LaunchAgents` or
`~/.config/systemd/user`, and registers user services. A sandboxed agent usually cannot do that
inside its sandbox. Request permission to run this one command outside the sandbox, with network
access (for example Codex's escalated permissions, or Claude Code's normal permission prompt).
Allow up to 10 minutes. The download is about 170 MB.

Set `XUANWU_AGENT_SKILL_TARGET` to the agent you are: `codex` or `claude`.

```bash
curl -fsSL https://raw.githubusercontent.com/williamnie/xuanwu/main/scripts/install-release.sh \
  | XUANWU_ADDR=127.0.0.1:3008 XUANWU_AGENT_SKILL_TARGET=codex bash
```

If the person picked tools in step 2, add them as a comma-separated list, for example
`XUANWU_INSTALL_TOOLS=dws,lark-cli,herdr`. They come from each tool's official installer or npm
package and go into `~/.local`. Do not add tools the person did not pick.

The variables go after the pipe, on `bash`. Placed before `curl`, the installer would not see them.

`127.0.0.1` keeps Xuanwu reachable only from this computer. If the person says they want to use
it from their phone or another computer, use `XUANWU_ADDR=0.0.0.0:3008` instead. Access still
requires the token. Running the same command again later changes the address and keeps all data.

## 4. Read the result

A successful install ends with one line in this format:

```text
[install] RESULT status=ok version=v0.x.y url=http://127.0.0.1:3008/ bin=… path_ok=yes|no linger=yes|no skill=<dir>|none tools=dws:ok,lark-cli:missing,herdr:failed token_file=…
```

No `RESULT status=ok` line means the install failed: see [When something fails](#when-something-fails).

- `path_ok=no`: `~/.local/bin` is not on PATH, so the short `xuanwu` command will not work in a
  new terminal. Call the binary as `~/.local/bin/xuanwu` yourself. Offer the person this line for
  their shell startup file and add it only if they agree:
  `export PATH="$HOME/.local/bin:$PATH"`.
- `linger=no` (Linux only): Xuanwu runs while the person is logged in but stops when they log out.
  To keep it running, they need to run `sudo loginctl enable-linger $USER` once. Ask them, or run
  it only with their approval.
- `skill=<dir>`: the Xuanwu Skill is installed there and takes effect in your next session or turn.
- `tools=…`: `ok` is installed, `missing` was not asked for, `failed` did not install. Xuanwu works
  either way. For `failed`, find the lines after `[install] installing <tool>`, tell the person why in
  plain words, and say they can retry from the setup page in the browser.

## 5. Verify

```bash
~/.local/bin/xuanwu-daemon doctor
```

It should report the services as running and the server as healthy. If it does not, see the
table below.

## 6. Sign the person in

The installer prints a `next: sign in by running '<command>'` line. That command opens the
browser already signed in.

- **This machine has a desktop** (macOS, or Linux with `$DISPLAY`/`$WAYLAND_DISPLAY` set): run the
  command yourself, with its output discarded so the link never enters your transcript:
  `<command> >/dev/null 2>&1`. Then ask the person whether Xuanwu opened in their browser.
- **No desktop** (a server reached over SSH): tell the person to run, in their own terminal on
  this machine, `<command> --print`, and open the printed link on their computer. When Xuanwu
  listens on `127.0.0.1`, they also need an SSH tunnel, e.g.
  `ssh -L 3008:127.0.0.1:3008 <this-host>`.
- In Claude Code, the person can run it in this session themselves by typing `! <command>`.

The browser then walks them through setup: connecting a model, the tools (any you installed already
show as installed), choosing projects, and signing in to DingTalk or Feishu. That part is theirs. Do
not sign in to `dws` or `lark-cli` for them in the terminal. You are done.

## 7. Report to the person

Keep it to a few lines:

1. Xuanwu `<version>` is installed and running at `<url>`.
2. Whether the browser opened. If it did not, the one command they should run.
3. Anything still needing them: `path_ok=no`, `linger=no`, a changed port.
4. Where the Xuanwu Skill went (`skill=` value), and that they can now ask you things like
   "put these tasks into Xuanwu and start them".
5. Which tools were installed, and what is left for the person: signing in to DingTalk or Feishu
   during setup, or switching Claude to herdr in Settings → AI connections.
6. How to stop it: `~/.local/bin/xuanwu-daemon stop`. Uninstall with
   `~/.local/bin/xuanwu-daemon uninstall`, which keeps data.

Do not include the token or the sign-in link.

## When something fails

| Error line | Meaning | What to do |
| --- | --- | --- |
| `curl: (22) … 404` on the installer or a release file | The repository or release is not public, or the network blocks GitHub. | Stop and tell the person. |
| `missing required command: X` | A basic tool is missing. | Ask before installing it with the system package manager, then rerun step 3. |
| `unsupported OS` / `unsupported architecture` | The platform is not supported. | Stop and tell the person. |
| `SHA-256 mismatch` | The download was corrupted or tampered with. | Retry step 3 once. If it fails again, stop. |
| `GitHub artifact attestation verification failed` | The signature check failed while required. | Stop and report. Do not skip verification. |
| `Failed to connect to bus` / `systemctl --user` errors (Linux) | No user systemd session, e.g. inside `su`, `sudo -u`, or a container. | Ask the person to log in as this user directly (desktop or SSH) and retry. Trying `export XDG_RUNTIME_DIR=/run/user/$(id -u)` first is fine. |
| `Core did not become ready` / `Agentic Worker …` / `Web …` | A service did not start. | Read the last 50 lines of the logs: macOS `~/.local/state/xuanwu/logs/launchd*.err.log`, Linux `journalctl --user -u xuanwu-core -u xuanwu-agentic -u xuanwu-web -n 50`. If the ports are taken (`address already in use`), rerun step 3 adding `XUANWU_CORE_ADDR=127.0.0.1:3019 XUANWU_AGENTIC_ADDR=127.0.0.1:3020`. Otherwise report the log lines. Remove any token-looking strings before quoting them. |
| `codex not found …` warning | Codex is not installed. | Not an error. Mention that they can sign in with a subscription or API key in the browser, or install Codex later and run `~/.local/bin/xuanwu-daemon restart`. |
| `node not found …` warning | node is not installed. | Not an error. Only `lark-cli` and the Qoder agent need it. |
| `WARNING: <tool> was not installed` | An optional tool failed. Xuanwu itself is fine. | Not an install failure. Report it as described in step 4. |

All installer options are listed by
`curl -fsSL https://raw.githubusercontent.com/williamnie/xuanwu/main/scripts/install-release.sh | bash -s -- --help`.
