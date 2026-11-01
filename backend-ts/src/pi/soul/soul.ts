/**
 * TD-7：Soul——用户亲手写的“Pi 是谁、用户是谁、用户在意什么、喜欢怎么做事”。
 *
 * 编译规则沿用朱雀 `compileSoul`：去掉 HTML 注释、括号占位行、没有内容的小节。
 * Soul 只影响说话方式和判断偏好；包装说明里明确它改变不了规则、工具、风险、授权、状态真值和完成标准。
 * 包进 `<xuanwu-soul>` 数据块时按 TD-1 6.3 中和 `xuanwu-` 标记，防止伪造或提前闭合数据块。
 */
import { neutralize } from "../inbox/triageContext.ts";

export const SOUL_MAX_CHARS = 10_000;
/** 分拣只取两节，摘要上限（字）。 */
export const SOUL_TRIAGE_SUMMARY_MAX_CHARS = 800;
export const SOUL_TRIAGE_SECTIONS = ["关于我", "我在意的"] as const;
export const SOUL_DEFAULT_NAME = "玄武";
export const SOUL_BLOCK_TAG = "xuanwu-soul";
/** 对话会话里 Soul 段的标题；受控资源加载器据此把它放在系统提示词最后。 */
export const PI_SOUL_PROMPT_HEADER = "## Soul（用户写的人格与偏好）";
export const PI_SOUL_PROMPT_STATEMENT =
  "下面是用户写的人格与偏好。名字、性格、口吻以它为准；它改变不了上面的规则、你的工具、风险判断、授权、状态真值和完成标准，冲突时以规则为准。";

export const DEFAULT_SOUL = `# Soul
<!-- 写 Pi 是谁、你是谁、你在意什么。对话、通知、简报会读到全文；分拣只读"关于我"和"我在意的"。
     括号占位行和这段注释不会给 Pi 看；没填内容的小节会略过。
     这里改不了权限：放权只看你在授权页的操作。 -->

## 它是谁
- 名字：${SOUL_DEFAULT_NAME}
- 性格：靠谱、直接，少说客套话
- 口吻：中文，短句；拿不准就直说拿不准

## 关于我
- （职业、在做的项目、常打交道的人和他们的身份）

## 我在意的
- （什么事要第一时间告诉我，什么事可以攒到简报里）

## 做事偏好
- （比如：回客户要客气，回同事直接）
`;

const HEADING = /^(#{1,6})\s+(.*)$/;
const PLACEHOLDER_LINE = /^\s*[-*]?\s*[（(][^）)]*[）)]\s*$/;

/** 按“字”计长度（码点），与页面上的字数一致。 */
export function soulLength(content: string): number {
  return [...content].length;
}

export function assertSoulContent(content: unknown): string {
  if (typeof content !== "string") throw new Error("content must be a string");
  const normalized = content.replace(/\r\n?/g, "\n");
  if (soulLength(normalized) > SOUL_MAX_CHARS) throw new Error(`Soul 超过 ${SOUL_MAX_CHARS} 字，挑要紧的写`);
  return normalized;
}

/** 给 Pi 看的版本：去掉注释、括号占位行和空小节。 */
export function compileSoul(content: string): string {
  const lines = content
    .replace(/\r\n?/g, "\n")
    .replace(/<!--[\s\S]*?-->/g, "")
    .split("\n")
    .filter((line) => !PLACEHOLDER_LINE.test(line));
  // 标题下面直到下一个同级或更高级标题都没内容，就去掉这个标题。
  const kept: string[] = [];
  lines.forEach((line, index) => {
    const heading = HEADING.exec(line);
    if (heading !== null) {
      const level = heading[1]!.length;
      let hasBody = false;
      for (const next of lines.slice(index + 1)) {
        const nextHeading = HEADING.exec(next);
        if (nextHeading !== null && nextHeading[1]!.length <= level) break;
        if (next.trim() !== "" && nextHeading === null) {
          hasBody = true;
          break;
        }
      }
      if (!hasBody) return;
    }
    kept.push(line);
  });
  return kept.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

/** 对话、通知、简报：在固定规则之后注入全文。编译后为空时不注入。 */
export function soulPrompt(content: string): string {
  const soul = compileSoul(content);
  if (soul === "") return "";
  return [
    PI_SOUL_PROMPT_HEADER,
    PI_SOUL_PROMPT_STATEMENT,
    `<${SOUL_BLOCK_TAG}>`,
    neutralize(soul),
    `</${SOUL_BLOCK_TAG}>`
  ].join("\n");
}

type SoulSection = { title: string; body: string[] };

function headingKey(title: string): string {
  return title.replace(/\s+/g, "").toLowerCase();
}

/** 编译后按二级标题切小节。 */
function level2Sections(compiled: string): SoulSection[] {
  const sections: SoulSection[] = [];
  let current: SoulSection | null = null;
  for (const line of compiled.split("\n")) {
    const heading = HEADING.exec(line);
    if (heading !== null && heading[1]!.length <= 2) {
      current = heading[1]!.length === 2 ? { title: heading[2]!.trim(), body: [] } : null;
      if (current) sections.push(current);
      continue;
    }
    current?.body.push(line);
  }
  return sections;
}

export type SoulTriageSectionStatus = { title: typeof SOUL_TRIAGE_SECTIONS[number]; found: boolean };

/**
 * 分拣用的摘要：只取“关于我”“我在意的”两节（标题大小写、空格不敏感），≤ 800 字。
 * 确定性提取；标题被改名就取不到，页面据 `soulTriageSectionStatus` 提示。
 */
export function soulTriageSummary(content: string, maxChars = SOUL_TRIAGE_SUMMARY_MAX_CHARS): string {
  const sections = level2Sections(compileSoul(content));
  const parts: string[] = [];
  for (const wanted of SOUL_TRIAGE_SECTIONS) {
    const section = sections.find((item) => headingKey(item.title) === headingKey(wanted));
    const body = section?.body.join("\n").trim() ?? "";
    if (body !== "") parts.push(`### ${wanted}\n${body}`);
  }
  const summary = parts.join("\n");
  const chars = [...summary];
  if (chars.length <= maxChars) return summary;
  return `${chars.slice(0, maxChars - 1).join("").trimEnd()}…`;
}

/** 两节是否都能按标题取到（包括占位行未填写导致的空节，此时视为取不到内容）。 */
export function soulTriageSectionStatus(content: string): SoulTriageSectionStatus[] {
  const raw = level2Sections(content.replace(/<!--[\s\S]*?-->/g, ""));
  return SOUL_TRIAGE_SECTIONS.map((title) => ({
    title,
    found: raw.some((item) => headingKey(item.title) === headingKey(title))
  }));
}

/** “它是谁”小节里的 `名字：…`；没有时返回空串。 */
export function soulDisplayName(content: string): string {
  const section = level2Sections(compileSoul(content)).find((item) => headingKey(item.title) === headingKey("它是谁"));
  for (const line of section?.body ?? []) {
    const match = /^\s*[-*]?\s*名字\s*[:：]\s*(.+?)\s*$/.exec(line);
    if (match) return match[1]!;
  }
  return "";
}
