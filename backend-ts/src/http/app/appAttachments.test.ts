// 对话附件（2026-11-28）：手机上传图片和文件、随一句话交给玄武；文件按文本内联或只给元数据。全部为构造数据。
import { expect, test } from "bun:test";
import { autonomyFixture } from "../pi/piInboxAutonomy.testFixture.ts";
import { createRouter } from "../router.ts";
import { registerAppRoutes } from "./appApi.ts";
import { projectAppFeed } from "../../app/feedProjection.ts";
import { checkAppContract, type AppAttachment } from "../../app/appContract.ts";
import { piConversationPromptImages, piConversationPromptWithFiles, stripAttachedFilesBlock } from "../pi/piConversationImages.ts";
import { HttpError } from "../errors.ts";

const setup = autonomyFixture("xuanwu-app-attachments-");
const PNG = Buffer.from("89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415478da63f8ffff3f0005fe02fea7d6a2a90000000049454e44ae426082", "hex");

async function harness() {
  const f = await setup();
  const router = createRouter();
  const prompts: string[] = [];
  registerAppRoutes(router, { ...f.context, conversationPrompt: async (_, input) => {
    prompts.push(input.prompt);
    return { conversation_id: input.conversationId!, message_count: 2, pi_session_id: "fixture", session_file: "", status: "completed", text: "收到了。", title: "玄武", turn_id: "turn" };
  } });
  const upload = async (name: string, body: BlobPart, type = "") => {
    const form = new FormData();
    form.set("file", new File([body], name, { type }));
    return router.handle(new Request("http://localhost/api/app/uploads", { method: "POST", body: form }));
  };
  const say = (body: unknown) => router.handle(new Request("http://localhost/api/app/messages", { method: "POST", body: JSON.stringify(body) }));
  return { f, router, prompts, upload, say };
}

test("上传图片和文件，随一句话交给玄武；对话记录带附件，文本文件内联、二进制只给元数据", async () => {
  const { f, router, prompts, upload, say } = await harness();
  const imageResponse = await upload("截图.png", PNG, "image/png");
  expect(imageResponse.status).toBe(201);
  const image = await imageResponse.json() as AppAttachment;
  expect(checkAppContract("app.upload.v1", image)).toEqual([]);
  expect(image).toMatchObject({ kind: "image", name: "截图.png", mime: "image/png" });
  const log = await (await upload("error.log", "TypeError: x is undefined\n  at login.ts:12")).json() as AppAttachment;
  expect(log).toMatchObject({ kind: "file", mime: "text/plain" });
  const pdf = await (await upload("spec.pdf", Buffer.from([0x25, 0x50, 0x44, 0x46, 0x00, 0xff]))).json() as AppAttachment;
  expect(pdf).toMatchObject({ kind: "file", mime: "application/pdf" });

  expect((await say({ text: "看看这个报错", attachments: [image.id, log.id, pdf.id] })).status).toBe(200);
  expect(prompts[0]).toBe(`![截图.png](attachment://${image.id})\n\n[error.log](attachment://${log.id})\n\n[spec.pdf](attachment://${pdf.id})\n\n看看这个报错`);
  expect(piConversationPromptImages(f.db, prompts[0]!).map(item => item.mimeType)).toEqual(["image/png"]);
  const modelText = piConversationPromptWithFiles(f.db, prompts[0]!);
  expect(modelText).toContain("TypeError: x is undefined");
  expect(modelText).toContain("### spec.pdf（application/pdf，6 B）");
  expect(modelText).toContain("内容没有放进来");
  expect(stripAttachedFilesBlock(modelText)).toBe(prompts[0]);

  const sent = projectAppFeed(f.db).page.items.find(item => item.type === "message" && item.role === "user");
  expect(sent).toMatchObject({ text: "看看这个报错", attachments: [{ id: image.id, kind: "image" }, { id: log.id, kind: "file" }, { id: pdf.id, kind: "file" }] });

  const imageContent = await router.handle(new Request(`http://localhost/api/app/uploads/${image.id}/content`));
  expect(imageContent.headers.get("content-type")).toBe("image/png");
  expect(imageContent.headers.get("content-disposition")).toBeNull();
  const html = await (await upload("page.html", "<script>alert(1)</script>", "text/html")).json() as AppAttachment;
  const htmlContent = await router.handle(new Request(`http://localhost/api/app/uploads/${html.id}/content`));
  expect(htmlContent.headers.get("content-type")).toBe("application/octet-stream");
  expect(htmlContent.headers.get("content-disposition")).toContain("attachment");
  expect(htmlContent.headers.get("x-content-type-options")).toBe("nosniff");
});

test("只发附件可以不说话；空消息、失效附件、超过 10 个都拒绝", async () => {
  const { f, prompts, upload, say } = await harness();
  const image = await (await upload("a.png", PNG, "image/png")).json() as AppAttachment;
  expect((await say({ text: "", attachments: [image.id] })).status).toBe(200);
  expect(prompts[0]).toBe(`![a.png](attachment://${image.id})`);
  expect(projectAppFeed(f.db).page.items.find(item => item.type === "message" && item.role === "user")).toMatchObject({ text: "" });
  expect((await say({ text: "  " })).status).toBe(400);
  expect((await say({ text: "x", attachments: ["upload_missing"] })).status).toBe(400);
  const ids: string[] = [];
  for (let i = 0; i < 11; i++) ids.push((await (await upload(`n${i}.txt`, `note ${i}`)).json() as AppAttachment).id);
  expect((await say({ text: "x", attachments: ids })).status).toBe(400);
  expect((await say({ text: "x", attachments: ids.slice(0, 10) })).status).toBe(200);
  expect(() => piConversationPromptImages(f.db, ids.map(id => `[f](attachment://${id})`).join("\n"))).toThrow(HttpError);
  expect((await upload("empty.txt", "")).status).toBe(400);
});
