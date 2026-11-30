/**
 * 只读诊断：为什么玄武没能把话交给桌面 Codex App。不发消息、不抢锁。
 * 用法（在会话所在的电脑上）：bun scripts/codex-desktop-probe.ts <codex 会话 id> [CODEX_HOME]
 */
import { diagnoseDesktop } from "../src/providers/codex/desktopContinuationIpc.ts";
import { codexWriterHolder } from "../src/providers/codex/writerLockHolder.ts";

const [sessionId, codexHome] = process.argv.slice(2);
if (!sessionId) { console.error("用法: bun scripts/codex-desktop-probe.ts <codex 会话 id> [CODEX_HOME]"); process.exit(2); }
console.log(JSON.stringify({ writer_holder: await codexWriterHolder(sessionId, codexHome), desktop: await diagnoseDesktop(sessionId, codexHome) }, null, 2));
