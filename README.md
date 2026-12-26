# Xuanwu 玄武

[简体中文](README.zh-CN.md) · [Installation guide for coding agents](docs/agent-install.md) · [Apache 2.0 license](LICENSE)

Xuanwu is a personal assistant that runs on your computer. That computer is the **hub**. It remembers requests, schedules reminders, hands coding tasks to Codex or Claude, and checks the results against your instructions. The browser, phone app and desktop pet share one conversation. Keep the hub awake and online while you're away.

## Start with a request

> Lan says the order export in Starbridge has duplicate rows. Find out why. Leave the code alone for now.

Xuanwu asks how to reproduce it. You reply, “Go to page two, then export. The last row from page one appears twice. Once it's fixed, remind me to ask Lan to retest.”

The sidebar tracks the investigation and the reminder separately. When you want a fix, give the task a clear acceptance test, such as “The row count matches the filtered results and each order ID appears once.” Move it to the queue (排队) on the board.

Lan and Starbridge are fictional. Both screenshots show trial mode with a simulated model. No real project was touched.

![Trial conversation with reproduction steps and a retest checklist on the left and two to-dos on the right](docs/assets/core-trial-chat.png)

## Install from source

Use a Mac or Linux computer with Bun and a checkout containing the [new hub](backend-ts/src/core/web/main.ts). On Linux, install Bubblewrap (`bwrap`) so the hub can hide credentials from the commands it runs.
Start at the repository root.

```sh
cd backend-ts
bun install --frozen-lockfile --production
bun run src/core/web/main.ts --real
```

Leave that terminal open. Open the [local web page](http://127.0.0.1:3570/) on the hub. In a second terminal at the same repository root, get a sign-in code.

```sh
bun run backend-ts/src/core/web/code.ts
```

- The code works once and expires in ten minutes. Enter it yourself in the browser and keep it private.
- Choose ChatGPT sign-in (ChatGPT 登录), an API key (接口密钥) or your existing Codex login (沿用 Codex). Xuanwu tests the model, then walks you through devices, projects and plugins. To delegate coding tasks, install and sign in to the coding tool on the computer that will do the work.
- For a trial, run `bun run src/core/web/main.ts` in `backend-ts` instead. There's no browser code. External actions are simulated, but you still need a model and its usage may cost money.
- The web port defaults to 3570. If it's taken, check for an existing hub first. For an isolated test, use a temporary HOME and free ports, for example by appending `--port 13570 --door 13572` to the start command. Open the printed address. Changing ports alone still shares data.

## Connect a phone or desktop pet

**The phone works only on the local network.** Away from home, supply your own VPN with a route back to the hub's LAN. Devices use plain HTTP, normally on port 3572 (3573 in trial mode). The port stays closed until you pair a device. Use a trusted network and keep the ports off the public internet.

1. Go to Settings → Devices (设置 → 设备). Choose Pair phone (配手机) or Pair desktop pet (配桌宠), name it and select 出码. For the first device, generate a fresh sign-in code when prompted. If you already have a paired phone or pet, approve there.
2. **Phone** — Scan the QR code in the Xuanwu app or paste the pairing string. The 新玄武 section of the [Android build guide](mobile/README.md) explains how to build a separate app with Flutter that can coexist with the original. Demo mode runs offline.
3. **Desktop pet** — Use the command shown for your OS. On Mac, install Go and run it at the repository root. Installation closes the existing pet. On Linux, follow the Linux section of the [pet build instructions](desktop/pet/README.md), put `xuanwu-pet` on PATH and run the Linux command from the page.
4. Check the connection under Your devices (你的设备). Pairing details appear once and expire after ten minutes if unused. The QR code and command contain credentials. Select 撤掉 to revoke a lost device or exposed credential.

In normal use, use the phone or pet to approve actions that require confirmation. Countdown cards start counting when displayed and run automatically unless you tap Cancel (取消). Phone and pet pairing have not been verified on physical devices for this guide.

![Devices in trial mode with buttons to pair a phone, desktop pet or another computer](docs/assets/core-trial-devices.png)

## Plugins

Open Settings → Plugins (设置 → 插件) to connect or disconnect a plugin. Disconnecting preserves its records. In normal use the first four are on by default. DingTalk is opt-in.

| Plugin | What it does |
| --- | --- |
| Projects (项目) | Finds projects across computers. Choose a default machine and coding assistant, then type `@` to select a project in chat. |
| Issue board (issue 看板) | Holds tasks in triage (待定) until queued (排队). Open a task to see the result and commits. |
| Daily report (日报) | Summarizes your work and Xuanwu's by project each evening. |
| Remote control (遥控) | Get a notification when one of your Codex or Claude sessions pauses, then reply from the phone or pet. Xuanwu must be able to detect the session. |
| DingTalk (钉钉) | Receives messages, searches history and drafts replies. Install and sign in to `dws`, then enter your own `openDingTalkId` when prompted. Connect each account to only one hub at a time. |

## Data and backups

| Default location | Contents |
| --- | --- |
| `~/.xuanwu/core-home/` | Hub conversations, to-dos, plugin data, settings and credentials. The main database is `xuanwu.db`. |
| `~/.xuanwu/core-lab/` | Trial data, separate from normal use. |
| `~/.xuanwu/core-node/` | Data on a paired worker computer, including pairing credentials. |
| `~/.xuanwu/backups/core/` | Daily local backups in normal use. Xuanwu keeps the latest seven per data directory. Check the last backup time under Devices. |

Daily backups exclude project source files, model logins and device pairings. Keep separate copies of important files and protect the private data in backups. See [backup and recovery](backend-ts/src/core/backup/README.md).

## Upgrade or uninstall

**Running from source** — Press Ctrl+C to stop. To upgrade, back up first, switch to the updated source and repeat the installation steps. To uninstall, stop the process and remove the checkout if you no longer need it. This method registers no background service and leaves data in place.

### Run a release as a background service

Check the [latest release manifest](https://github.com/williamnie/xuanwu/releases/latest/download/release.json) first. Use the installer below only if `storage_compatibility` is `core-home`. If the latest release is still the old version, use the source instructions above.

The installer supports macOS and Linux on ARM64 and x86_64. It needs Bash, curl, tar, awk and either sha256sum or shasum. It sets up autostart with launchd or a systemd user service. Stop any source hub before installing.
Run the first line from the repository root. Once installed, use the second line for a sign-in code and open the same local web page.

```sh
bash scripts/install-release.sh hub
~/.xuanwu/core-release/app/xuanwu code
```

- If the installer detects an older Xuanwu, confirming the switch stops its services and disables autostart. The old data stays in place without automatic import. Pair devices again.
- **Upgrade** by repeating the first line. After stopping the service, the installer saves the previous program, service configuration and full data directory in `~/.xuanwu/core-release/previous/`. This copy can contain secrets. If startup fails, the installer attempts a rollback. Check its report.
- **Uninstall** with `bash ~/.xuanwu/core-release/app/install-release.sh uninstall`. Data and backups stay in place.
- **Return to the old Xuanwu** by disconnecting DingTalk in the new hub first. Skip the uninstall command above and run `bash ~/.xuanwu/core-release/app/install-release.sh restore-old` directly. This needs the switch record from installation.
