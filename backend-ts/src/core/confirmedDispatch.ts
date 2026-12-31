import type { Store } from "./db.ts";
import type { Cause, Pending } from "./gateRows.ts";
import { finishedEnvironment } from "./packages/delivery/finishedRelease.ts";
import { ANSWERED, type Turn } from "./turn.ts";

const consent = /^我?(?:同意|确认|批准|可以|好的?)了?[，,、\s]*/;
const proceed = /^(?:现在|立即|马上|直接|就)?(?:开始|开工|执行|继续|照办|按这个办)?[吧了]?$/;
const deploy = /^(?:发|发布|部署|上线|上|deploy|release)(?:到|至)?\s*(?:[a-z]+|正式|生产|开发|预发|测试)\s*(?:环境|站)?吧?$/i;

function matchesCommand(turn: Turn, args: Record<string, unknown>, hasOriginal: boolean) {
  const words = turn.mails[0].body.trim().replace(/[。！!]+$/, "").trim();
  const note = turn.mails[0].note ?? "", prefix = `${ANSWERED} T${turn.todo} 的这个问题：`;
  const reply = turn.todo !== undefined && note.startsWith(prefix);
  let command = words.replace(consent, "");
  const short = command !== words && proceed.test(command);
  if (short) {
    // 只说“同意”时，必须有唯一原单，或正在回答一条明确的推送、发布问题。
    if (!reply) return hasOriginal;
    command = note.slice(prefix.length).trim().replace(/^(?:是否|要不要|可以|要)/, "").replace(/(?:吗|么)?[?？]$/, "").trim();
  } else if (!reply && command === words) return false;

  // 选项可以包含补改、复测等前置工作。不能把转述、反问或延后要求当作放行。
  if (/[?？“”"'「」\n]|不|别|禁止|取消|暂停|等|问|确认后|明天|稍后|说|转述|自己|如果/.test(command)) return false;
  const action = (reply && !short ? command.replace(/^.{1,80}(?:通过|完成|修好|改动|补齐|改完|修完)后[，,\s]*/, "") : command)
    .replace(/^(?:一起|直接|立即|马上|现在|继续|就|再)/, "").trim();
  if (args.then === "push") return /^(?:推送|推上去|(?:git\s+)?push)吧?$/i.test(action);
  if (args.then !== "deploy" || !deploy.test(action)) return false;
  const target = finishedEnvironment(action);
  return !!target && target === finishedEnvironment(String(args.task));
}

/** 返回主人同意的那封信的编号，只缩短派单的等待，不替代核对和授权。原单由关口按完整参数匹配。 */
export function confirmedDispatch(store: Store, turn: Turn, now: number, args: Record<string, unknown>, todo?: number, original?: Pending) {
  const [mail] = turn.mails;
  if (turn.from !== "owner" || turn.job || turn.hand || turn.deviceId || turn.mails.length !== 1 || mail.who !== "owner"
    || turn.todo !== undefined && turn.todo !== todo || !matchesCommand(turn, args, !!original)) return;
  if (original) {
    const cause = JSON.parse(original.cause) as Cause;
    if (original.kind !== "once" || original.latest_at === null || original.latest_at <= now
      || original.todo !== (todo ?? null) || original.created_at > mail.received_at
      || cause.dispatch !== "release" || cause.hand || cause.deviceId || cause.job || original.root) return;
  }
  // 当面还摆着其他待办的卡，不拿一句“同意”猜是哪一单。指定待办的答复只看该待办。
  if (store.get(`select 1 from grants where id!=? and state in ('card','counting') and latest_at>?
    and (? is null or todo=?) and (action='job_code' or ?=1)`,
    original?.id ?? 0, now, turn.todo ?? null, turn.todo ?? null, original ? 1 : 0)) return;
  if (!store.get("select 1 from grants where action='job_code' and json_extract(cause,'$.confirmedBy')=?", mail.id)) return mail.id;
}
