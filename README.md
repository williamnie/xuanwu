# Xuanwu 玄武

[简体中文](README.zh-CN.md) · [Installation guide for coding agents](docs/agent-install.md) · [Apache 2.0 license](LICENSE)

Xuanwu is a personal assistant that runs on your computer. That computer is the **hub**. It remembers requests, schedules reminders, hands coding tasks to Codex or Claude, and checks the results against your instructions. The browser, phone app and desktop pet share one conversation. Keep the hub awake and online while you're away.

## Start with a request

> Lan says the order export in Starbridge has duplicate rows. Find out why. Leave the code alone for now.

Xuanwu asks how to reproduce it. You reply, “Go to page two, then export. The last row from page one appears twice. Once it's fixed, remind me to ask Lan to retest.”

The sidebar tracks the investigation and the reminder separately. When you want a fix, give the task a clear acceptance test, such as “The row count matches the filtered results and each order ID appears once.” Move it to the queue (排队) on the board.

Lan and Starbridge are fictional. Both screenshots show trial mode with a simulated model. No real project was touched.

![Trial conversation with reproduction steps and a retest checklist on the left and two to-dos on the right](docs/assets/core-trial-chat.png)

## Install the public source in an isolated directory

The commands pin the full revision of `916afc4e` on `feat/matter-session`. The default branch `main` and release `v0.4.5` still contain the old Xuanwu.
The trial screenshots show a newer local build. First-run setup, the unified Settings page, daily reports and the new release installer all came after the pinned revision.

Use macOS or Linux with Bun, curl and tar. Linux also needs working Bubblewrap (`bwrap`). Both the source hub and the newer local release build must pass the command isolation check before saving model keys or starting ChatGPT sign-in. If Devices shows 凭据没藏住, fix isolation and restart the test instance.

Start **both terminals in the same new, empty temporary directory**. Check that ports 13570 and 13572 are free. Copy each block in full. The first creates a private `xuanwu-test` directory and stops if it already exists. This runs real functionality with a temporary HOME and separate data. Keep real accounts and tasks out of this test.

**Terminal 1** downloads, installs and starts the hub. Leave it running.

```sh
(
  set -eu
  box="$(pwd -P)/xuanwu-test"
  mkdir -m 700 "$box"
  mkdir "$box/home" "$box/src"
  rev=916afc4e835d4c50071fb75702b7a3d9d44f75b3
  curl -q -fsSL "https://codeload.github.com/williamnie/xuanwu/tar.gz/$rev" -o "$box/src.tgz"
  tar -xzf "$box/src.tgz" --strip-components=1 -C "$box/src"
  cd "$box/src/backend-ts"
  env -i HOME="$box/home" PATH="$PATH" bun install --frozen-lockfile --production
  exec env -i HOME="$box/home" PATH="$PATH" bun run src/core/web/main.ts --real --dir "$box/data" --port 13570 --door 13572
)
```

**Terminal 2** gets the code after terminal 1 prints the test address. Open the [test page](http://127.0.0.1:13570/) and enter the single-use code yourself within ten minutes. Repeat this whole block for another code. Avoid the shorter command shown by the page.

```sh
(
  set -eu
  box="$(pwd -P)/xuanwu-test"
  test -f "$box/data/xuanwu.db"
  cd "$box/src/backend-ts"
  exec env -i HOME="$box/home" PATH="$PATH" bun run src/core/web/code.ts --dir "$box/data"
)
```

Run `curl -fsS http://127.0.0.1:13570/api/alive` and expect `{"ok":true}`. Keep codes, keys and pairing details out of logs.
Supply your own trusted local mock model. In the conversation sidebar, open 模型 → 接口密钥 → 自填地址 → 添加. Enter a name, the OpenAI-compatible base URL and model ID. Leave the key blank if the mock needs none. Click 试问并保存, select that model for both 主脑 and 帮手, then click 试问并保存 again. Send “星桥测试” and verify that the mock replies.

Test data lives in `xuanwu-test/data`, the temporary HOME in `xuanwu-test/home` and the source in `xuanwu-test/src`. For everyday use, configure ChatGPT, a model key or an existing Codex login in a separate regular environment. Model calls may cost money. Delegating code also requires a signed-in coding tool on the worker computer.

## Connect a phone or desktop pet

**The phone is LAN-only.** Away from home, use your own VPN back to the hub's LAN. Devices use plain HTTP. Stay on trusted networks and keep ports private. **Clicking 出码 and confirming opens the listener immediately, even before anyone scans the code.** The device port defaults to 3572, or 3573 in trial mode. The test above uses 13572. The listener closes once all devices and pending codes are revoked or the last unused code expires with no other devices left.

1. Open Devices (设备) in the remote revision's conversation sidebar, or 设置 → 设备 in the local build. Choose 配手机 or 配桌宠, name it and select 出码. For the first device, generate a fresh sign-in code when prompted. If you already have a paired phone or pet, approve there.
2. **Phone** — Scan the QR code in the Xuanwu app or paste the pairing string. The 新玄武 section of the [Android build guide](mobile/README.md) explains how to build a separate app with Flutter that can coexist with the original. Demo mode runs offline.
3. **Desktop pet** — Use the command shown for your OS. On Mac, install Go and run it at the repository root. Installation closes the existing pet. On Linux, follow the Linux section of the [pet build instructions](desktop/pet/README.md), put `xuanwu-pet` on PATH and run the Linux command from the page.
4. Check the connection under Your devices (你的设备). Pairing details appear once and expire after ten minutes if unused. The QR code and command contain credentials. Select 撤掉 to revoke a lost device or exposed credential.

In normal use, use the phone or pet to approve actions that require confirmation. Countdown cards start counting when displayed and run automatically unless you tap Cancel (取消). Phone and pet pairing have not been verified on physical devices for this guide.

![Devices in trial mode with buttons to pair a phone, desktop pet or another computer](docs/assets/core-trial-devices.png)

## Plugins

Open Plugins (插件) in the remote revision's conversation sidebar, or 设置 → 插件 in the local build. Disconnecting preserves records. In real mode, Projects, Issue board and Remote control are on by default. DingTalk and Feishu are opt-in. Daily report is available only in the newer local build and defaults to on.

| Plugin | What it does |
| --- | --- |
| Projects (项目) | Finds projects across computers. Choose a default machine and coding assistant, then type `@` to select a project in chat. |
| Issue board (issue 看板) | Move manual tasks from triage (待定) to queued (排队). Approved coding tasks from chat appear automatically. Follow-ups stay on the same card. The coding agent handles authorized pushes and deployments using the project workflow. Xuanwu checks the result. |
| Daily report (日报, local build only) | Summarizes your work and Xuanwu's by project each evening. |
| Remote control (遥控) | Get a notification when one of your Codex or Claude sessions pauses, then reply from the phone or pet. Xuanwu must be able to detect the session. |
| DingTalk (钉钉) | Receives messages, searches history and drafts replies. Install and sign in to `dws`, then enter your own `openDingTalkId` when prompted. Connect each account to only one hub at a time. |
| Feishu (飞书, local build only) | Install with `npm install -g @larksuite/cli` and follow the plugin page to sign in as yourself. Polls every minute, triages direct messages and group mentions, and keeps other group messages for context. Supports history and shows a confirmation card before sending a text reply. Catch-up overlaps the last successful poll by 5 minutes, with a 24-hour window and up to 5 pages of 50 messages per search. No native quotes, image or file transfers, or migration of old Feishu settings. |

### What carries over from DingTalk

When started with `--real` or from the newer release package, the hub looks for the old database only at `~/Library/Application Support/xuanwu-bun-live/state/runner.db` under the active HOME. It inherits readable, compatible DingTalk settings if they parse. Values already set on the new hub win. The temporary HOME cannot pick up the usual account's database.
Stop the old hub before enabling DingTalk manually. The new hub refuses to enable it if the local health check on port 3008 still responds. You also need a working `dws` login and your own `openDingTalkId`.
On first connection, the plugin picks up known chats and the last message timestamp, then tries to fill gaps. It imports nonempty `tier_override` values from `inbox_chats` and `inbox_people` for chat and contact rules where available. This runs once, including for earlier installations that imported only the chats. This excludes full database migration, a complete message archive and ongoing synchronization of old settings.

## Data and backups

| Default location | Contents |
| --- | --- |
| `~/.xuanwu/core-home/` | Hub conversations, to-dos, plugin data, settings and credentials. The main database is `xuanwu.db`. |
| `~/.xuanwu/core-lab/` | Trial data when running source without `--real` or `--dir`. |
| `~/.xuanwu/core-node/` | Data on a paired worker computer, including pairing credentials. |
| `~/.xuanwu/backups/core/` | Daily local backups in normal use. Xuanwu keeps the latest seven per data directory. Check the last backup time under Devices. |

Daily backups exclude project source files, model logins and device pairings. Keep separate copies of important files and protect the private data in backups. See [backup and recovery](backend-ts/src/core/backup/README.md).

## Upgrade or uninstall

**Source** — Press Ctrl+C to stop. No service is registered. Before upgrading, stop the hub and back up. Install dependencies in the new source and reuse the same HOME and data directory. Repeating the pinned download will not upgrade it. To uninstall, stop the process and remove the source if appropriate. The test directory also contains data and backups. Check before deleting it.

### Release installer available only in the newer local build

The following workflow requires the new `scripts/install-release.sh` found in local commit `d9b1d0e8`. **Do not run release installation commands on the downloaded `916afc4e` or `main`**. Their scripts with the same name use the old workflow. You need both the updated script and a [latest release manifest](https://github.com/williamnie/xuanwu/releases/latest/download/release.json) with `storage_compatibility` set to `core-home`. Release `v0.4.5` fails that check.

Supported systems are macOS and Linux on ARM64 and x86_64 with Bash, curl, tar, awk, either sha256sum or shasum, and launchd or a systemd user service. The Linux package also requires working `bwrap` to save model keys or sign in to ChatGPT.
Only after both checks and permission to switch, run `bash scripts/install-release.sh hub` at the newer source root to install or upgrade the background service. It uses the current user's regular HOME and web port 3570, separate from the test above. Have the user obtain the code privately in that environment.

- Confirming the switch stops old services and disables their autostart. Old data stays in place. See the DingTalk conditions above and pair devices again.
- Upgrades stop the service and save the previous program, service configuration and full data in `~/.xuanwu/core-release/previous/`. This copy may contain secrets. If startup fails, check the rollback result.
- Remove the release with `bash ~/.xuanwu/core-release/app/install-release.sh uninstall`. Data and backups remain.
- To restore old services when a switch record exists, disconnect DingTalk in the new hub and run `bash ~/.xuanwu/core-release/app/install-release.sh restore-old` instead of uninstalling.
