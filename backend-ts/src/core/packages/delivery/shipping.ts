import { listed, showPath } from "../codeReport.ts";
import type { HandoverFields, HandoverResult } from "../node/handover.ts";
import type { Candidate } from "./changeEvidence.ts";
import type { Preflight } from "./changeTypes.ts";
import type { EffectPlan } from "./effectTypes.ts";
import { branchName, short } from "./handover.ts";

/** 往外发只看三样：提交对不对、主人准没准、发完是不是真的到了。目录里没提交的不挡推送，要上线就先列出来。 */
const MOST = 24;

/** 现在推上去会怎样。started 是开工时远端在哪，被人退回去过就看得出来。 */
export function pushTrouble(ref: string, { remoteBefore, range = [], fastForward }: Pick<Preflight, "remoteBefore" | "range" | "fastForward">, started?: string | null): string | undefined {
  const name = branchName(ref);
  if (!remoteBefore) return `远端还没有 ${name} 这个分支，第一次推要主人自己来`;
  if (fastForward === false) return `远端的 ${name} 多了别人的提交，要先合进来再验一遍才能推，玄武不自己合，也不强推`;
  if (started && range.includes(started)) return `远端的 ${name} 被人往回退过，现在推会把退掉的又带上去。先弄清为什么退`;
  if (range.length > MOST) return `底下一共压着 ${range.length} 个没推的提交，太多了，主人先自己看着推一次`;
}

/** 远端走到前面去了，是不是已经带着这个提交。远端那个提交本地没有就说不准，当没有。 */
export async function already(oid: string, { remoteBefore, fastForward }: Pick<Preflight, "remoteBefore" | "fastForward">, look: (fields: HandoverFields) => Promise<HandoverResult>): Promise<boolean> {
  if (remoteBefore === oid) return true;
  if (!remoteBefore || fastForward !== false) return false;
  const seen = await look({ base: oid, tip: remoteBefore });
  return seen.ok && !seen.lost;
}

/** 卡上要写明的。own 是这件活自己的提交，别的都是压在底下、会一起推出去的。 */
export interface ShipNotes {
  commits: Array<{ oid: string; subject: string; own: boolean }>;
  /** 目录里没提交的。没看成就没有这一项。 */ loose?: string[]; looseTotal?: number;
  /** 还没验的。 */ open: string[];
  /** 它没报提交号，own 是按时间猜的。 */ unnamed?: boolean;
  /** 它说没提交的是什么、为什么。提交了一部分的也写。 */ uncommitted?: string;
  /** 主人要推的就是现在这一整版，不分哪几个是这次改的。 */ whole?: true;
  /** 没查成里头有没有私钥。 */ unscanned?: true;
}
/** 收活时认下的，出卡时拿来对。started 是开工时远端在哪。 */
export interface HandedOver { commits: string[]; unnamed: boolean; uncommitted?: string; open: string[]; started: string | null; shipOnly: boolean }

export function notesOf(plan: Pick<EffectPlan, "kind" | "oid" | "range" | "authorRange">, handed: HandedOver | undefined, seen: HandoverResult | undefined): ShipNotes {
  const own = new Set(handed?.commits ?? plan.authorRange), got = seen?.ok ? seen : undefined, titles = new Map(got?.commits.map(one => [one.oid, one.subject]));
  if (got?.title) titles.set(plan.oid, got.title);
  const { loose, looseTotal } = got ?? {};
  return {
    commits: (plan.kind === "push" ? plan.range : [plan.oid]).map(oid => ({ oid, subject: titles.get(oid) ?? "", own: own.has(oid) })),
    ...(loose ? { loose: loose.slice(0, 50).map(one => one.path), looseTotal: looseTotal ?? loose.length } : {}),
    ...(plan.kind === "push" && !got?.keys ? { unscanned: true } : {}), open: handed?.open ?? [], ...(handed?.shipOnly ? { whole: true } : handed?.commits.length === 0 || handed?.uncommitted ? { uncommitted: handed.uncommitted ?? "没说原因" } : handed?.unnamed ? { unnamed: true } : {}),
  };
}

const goesLive = (plan: Pick<EffectPlan, "kind" | "profile">) => plan.kind === "deploy" || plan.profile.trigger === "auto";
/** 主人先前给过的准许只管平常的情形。夹着别的提交、只提交了一部分、有没验的、上线时还有没提交的，都得当面再点一次。 */
export const askFirst = (plan: Pick<EffectPlan, "kind" | "profile">, notes: ShipNotes) =>
  notes.commits.some(one => plan.kind === "push" && !one.own) || !!notes.unnamed || !!notes.unscanned || notes.open.length > 0 || notes.uncommitted !== undefined || goesLive(plan) && notes.looseTotal !== 0;

export function noteLines(plan: Pick<EffectPlan, "kind" | "oid" | "profile">, { commits, loose, looseTotal = 0, open, unnamed, uncommitted, whole, unscanned }: ShipNotes): string[] {
  const live = goesLive(plan);
  return [
    ...(plan.kind === "push" ? [`这次推出去 ${commits.length} 个提交：`, ...commits.map(one => `${one.oid} ${one.subject}${one.own || whole ? "" : "（不是这次改的，压在底下一起推）"}`)] : [`只上线 ${plan.oid} ${commits[0]?.subject ?? ""}`.trimEnd()]),
    unnamed && "它没报提交号，哪几个是这次改的是按时间列的，对一对",
    uncommitted !== undefined && `${commits.some(one => one.own) ? "这件事还有没提交的" : "这件事没有自己的提交"}，它说：${uncommitted}`,
    loose && looseTotal > 0 && (live ? `目录里还有没提交的，不会上线：${listed(loose, looseTotal, 20)}` : `目录里还有没提交的，这次不推：${listed(loose, looseTotal)}`),
    !loose && live && "没看成目录里还有没有没提交的文件。有的话不会上线",
    unscanned && "没查成这几个提交里有没有私钥，不放心就先看一眼",
    open.length > 0 && `还没验的：${open.join("；")}`,
  ].filter((row): row is string => !!row);
}

/** 上线要在这个目录里打包的，先看它停在哪、要打包的地方干不干净。 */
export function packTrouble(oid: string, seen: HandoverResult): string | undefined {
  if (!seen.ok) return undefined;
  if (seen.repository.head !== oid) return `目录现在停在 ${seen.repository.head ? short(seen.repository.head) : "一个空的分支"}，要上线的是 ${short(oid)}。先切回去再上，或者让玄武验了现在这版再上`;
  if (seen.within?.length) return `要打包的地方还有没提交的：${listed(seen.within)}。先提交或者挪开，不然会一起带上线`;
}
/** 要推的这一段里带着私钥，推上去就收不回来了。 */
export const keyTrouble = (seen: HandoverResult) => seen.ok && seen.keys?.length ? `要推的提交里像是有私钥：${seen.keys.map(one => `${showPath(one.path)}（${short(one.oid)}）`).join("、")}。先从提交里拿掉，那把钥匙也最好换一把` : undefined;
/** 验过的那个提交还在不在它那个分支上。 */
export const gone = (candidate: Pick<Candidate, "branch">, oid: string) => `验过的提交 ${short(oid)} 已经不在 ${branchName(candidate.branch)} 上了，可能被退掉或者改写了。要的话重新派一次`;
