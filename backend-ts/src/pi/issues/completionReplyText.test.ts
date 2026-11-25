import { expect, test } from "bun:test";
import { addressedToOwner, preparedReply, recipientNames } from "./completionReplyText.ts";

// Issue #1156：#1155 执行者最终输出的形状。
const FINAL_MESSAGE = [
  "可直接转发给张皓：",
  "",
  "> 张皓，我看了下，MOVO Web 之前已经接了 GA4、GTM 和 `window.dataLayer`。",
  ">",
  "> 截图里的 `checkout_status_observed` 是支付状态诊断事件，**目前还没有发 purchase**。",
  "",
  "我没有改代码。"
].join("\n");

test("prepared reply takes the quoted block under a forward header and strips markdown", () => {
  expect(preparedReply(FINAL_MESSAGE)).toBe(
    "张皓，我看了下，MOVO Web 之前已经接了 GA4、GTM 和 window.dataLayer。\n\n截图里的 checkout_status_observed 是支付状态诊断事件，目前还没有发 purchase。"
  );
});

test("no prepared reply without a header, for truncated or oversize blocks", () => {
  expect(preparedReply("> 只是引用\n> 没有标题")).toBe("");
  expect(preparedReply("回复草稿：\n> 前半段...[truncated]")).toBe("");
  expect(preparedReply(`回复草稿：\n> ${"长".repeat(2001)}`)).toBe("");
  expect(preparedReply("已完成排查，结论见下。")).toBe("");
});

test("recipient names include the Chinese name after an English one", () => {
  expect(recipientNames(["Aimee 张皓", "同事", "A"])).toEqual(["Aimee 张皓", "张皓", "同事"]);
});

test("owner-facing wording is rejected, direct address to the recipient is kept", () => {
  const names = recipientNames(["Aimee 张皓"]);
  expect(addressedToOwner("已核查并整理好 GA 接入现状、支付成功事件的问题和待确认项，给张皓的回复草稿也准备好了。本次仅做排查说明，未改动埋点。", names)).toBe(true);
  expect(addressedToOwner("我已经跟张皓说明了情况。", names)).toBe(true);
  expect(addressedToOwner("PI 验收通过。", names)).toBe(true);
  expect(addressedToOwner("张皓，我看了下，前端还没有发 purchase，交易号还要和后端确认。", names)).toBe(false);
});
