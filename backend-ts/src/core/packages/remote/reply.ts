import { Type } from "@sinclair/typebox";
import { isAbsolute } from "node:path";
import { AppReplySessionSchema } from "../../../app/appSubjectsContract.ts";
import { effortLevels, modelId, type ReplyExtras } from "../../../app/sessionReplySettings.ts";
import { fileLine, type Attachments } from "../../attachments.ts";
import { Refused } from "../../turn.ts";
import type { Site } from "./remote.ts";

/** 仅工作台扩展。手机仍用 app.v1，浏览器只能引用中枢收到的附件编号。 */
export const WorkspaceReply = Type.Object({
  ...AppReplySessionSchema.properties,
  text: Type.String({ maxLength: 4000 }),
  settings: Type.Optional(Type.Object({
    model: Type.Optional(Type.String({ pattern: modelId.source })),
    effort: Type.Optional(Type.Union(effortLevels.map(level => Type.Literal(level)))),
    speed: Type.Optional(Type.Union([Type.Literal("fast"), Type.Literal("standard")])),
  }, { additionalProperties: false, minProperties: 1 })),
  files: Type.Optional(Type.Array(Type.String({ pattern: "^[0-9a-f-]{36}$" }), { minItems: 1, maxItems: 10, uniqueItems: true })),
}, { additionalProperties: false });

export function replyExtras({ settings, files }: ReplyExtras): ReplyExtras | undefined {
  if (!settings && !files) return;
  return { ...(settings ? { settings: { model: settings.model, effort: settings.effort, speed: settings.speed } } : {}), ...(files ? { files } : {}) };
}

export async function deliverFiles(store: Attachments, ids: string[], site: Site, active: () => boolean) {
  const files = store.hand(store.pick(ids));
  for (const file of files) {
    if (!active()) throw new Refused("回话入口已经失效");
    if (site.id !== "local") {
      if (!site.transfer) throw new Refused("原电脑暂时收不了附件");
      file.path = await site.transfer(file.path!, active);
    }
    if (!file.path || !isAbsolute(file.path) || /[\x00-\x1f\x7f]/.test(file.path)) throw new Refused("没有拿到附件位置");
  }
  return { lines: files.map(fileLine), images: files.filter(f => f.kind === "image").map(f => f.path!) };
}
