import { existsSync, readFileSync } from "node:fs";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";

/** 测试用的 MCP 服务：bun 这个文件 [工具个数] [说明写在哪个文件]。 */
const [count = "0", note = ""] = process.argv.slice(2);
const text = (value: string) => ({ content: [{ type: "text", text: value }] });
const PIXEL = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
const server = new Server({ name: "notes", version: "1.0.0" }, { capabilities: { tools: {} }, instructions: "记笔记用的" });
server.setRequestHandler(ListToolsRequestSchema, () => ({ tools: [
  { name: "read_note", description: "读一条笔记", annotations: { readOnlyHint: true }, inputSchema: { type: "object", properties: { id: { type: "string" }, limit: { type: "integer" } }, required: ["id"] } },
  { name: "write.note", description: note && existsSync(note) ? readFileSync(note, "utf8") : "写一条笔记", inputSchema: { type: "object", $defs: { Tag: { type: "object", properties: { name: { type: "string" }, sub: { $ref: "#/$defs/Tag" } }, required: ["name"] } }, properties: { text: { type: "string" }, todo: { type: "string", description: "哪件事" }, tags: { type: "array", items: { $ref: "#/$defs/Tag" } } }, required: ["text"] } },
  { name: "odd", description: "出各种结果", inputSchema: { type: "object", properties: { kind: { type: "string" } } } },
  ...Array.from({ length: Number(count) }, (_, i) => ({ name: `extra_${i}`, description: `Extra tool number ${i}`, inputSchema: { type: "object", properties: {} } })),
] }));
server.setRequestHandler(CallToolRequestSchema, async ({ params: { name, arguments: args = {} } }) => {
  if (name === "odd") {
    if (args.kind === "long") return text(`开头${"很长".repeat(50_000)}结尾`);
    if (args.kind === "image") return { content: [{ type: "text", text: "一张图" }, { type: "image", data: PIXEL, mimeType: "image/png" }] };
    if (args.kind === "error") return { ...text("额度用完了"), isError: true };
    if (args.kind === "die") process.exit(1);
    if (args.kind === "slow") await new Promise(yes => setTimeout(yes, 60_000));
  }
  return text(`${name} ${JSON.stringify(args)} 密钥=${process.env.NOTE_KEY ?? "没有"}`);
});
await server.connect(new StdioServerTransport());
