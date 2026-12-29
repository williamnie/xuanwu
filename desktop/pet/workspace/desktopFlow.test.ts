import { expect, test } from "bun:test";
import { replyDrafts } from "./replyDrafts.ts";
import { settingsDepth, sessionPath, matchSessions } from "./navigation.ts";
import { petStatus } from "./petStatus.ts";
import { ui } from "./ui.ts";
import { setLanguage } from "../../../backend-ts/src/core/web/i18n.ts";

test("回答只带所选任务，一般草稿和附件各自保留，重复进入不会拼接引用", () => {
  const drafts = replyDrafts(() => [] as string[]);
  const plain = drafts.open("");
  plain.text = "核对退款";
  plain.files.push("退款清单");
  const answer = drafts.open("Issue #1 登录超时");
  expect(answer.text).toBe("");
  expect(answer.files).toEqual([]);
  answer.text = "保存一天";
  expect(drafts.open("Issue #1 登录超时")).toBe(answer);
  expect(answer.request(answer.text, []).text).toBe("关于 Issue #1 登录超时\n保存一天");
  expect(drafts.open("Issue #2 登录超时").text).toBe("");
  expect(drafts.open("")).toMatchObject({ text: "核对退款", files: ["退款清单"] });
  expect(plain.request("  原文  ", []).text).toBe("原文");
});

test("回到 Agents 用会话标识，失效的选择不跳到别的同名会话", () => {
  const session = { id: "local", subject_key: "session:a/b", title: "导出退款清单", project: "商城", machine: "Mac", agent: "claude" };
  expect(sessionPath("session:a/b", [session])).toBe("remote/session%3Aa%2Fb");
  expect(sessionPath("session:a/b", [])).toBe("remote");
  expect(sessionPath("", [session])).toBe("remote");
  expect(matchSessions("  退款 ", [session])).toEqual([session]);
  expect(matchSessions("claUDe", [session])).toEqual([session]);
  expect(matchSessions("商城", [session])).toEqual([session]);
  expect(matchSessions("Mac", [session])).toEqual([session]);
  expect(matchSessions(" ", [session])).toEqual([]);
});

test("设置返回原项目，组内切页保持来源，直接进入设置有安全退路", () => {
  expect(settingsDepth("project/7", "settings/projects/7")).toBe(1);
  expect(settingsDepth("settings/projects/7", "settings/usage", 1)).toBe(2);
  expect(settingsDepth("settings/usage", "chat", 2)).toBe(0);
  expect(settingsDepth("settings/usage", "settings/projects/7")).toBe(0);
});

test("桌宠配对、可见性和在线状态分开；切换语言不保留中文界面词", () => {
  try {
    setLanguage("zh");
    const offline = { visible: false, paired: true, connection: { state: "off", message: "" } };
    expect(petStatus(offline)).toContain("已配对");
    expect(petStatus(offline)).toContain("未显示");
    expect(petStatus({ ...offline, paired: false })).toContain("未配对");
    expect(petStatus({ ...offline, visible: true, connection: { state: "away", message: "" } })).toContain("离开");
    setLanguage("en");
    expect(ui("全部状态", "All statuses")).toBe("All statuses");
    expect(petStatus({ ...offline, connection: { state: "online", message: "" } })).toMatch(/Connected/);
  } finally { setLanguage("auto"); }
});

test("原样重试不会因切换语言更改正文或请求编号", () => {
  try {
    setLanguage("zh");
    const draft = replyDrafts(() => []).open("Issue #5 结算");
    const first = draft.request("请保留订单", ["image-1"]);
    setLanguage("en");
    expect(draft.request("请保留订单", ["image-1"])).toEqual(first);
    expect(draft.request("新的回复", ["image-1"]).key).not.toBe(first.key);
  } finally { setLanguage("auto"); }
});

test("只有摘要的 Agent 会话也能按列表上显示的文字找到", () => {
  const session = { id: "abc", title: "", summary: "导出退款清单", project: "商城", machine: "Mac", agent: "claude" };
  expect(matchSessions("退款", [session])).toEqual([session]);
});
