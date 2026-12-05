import { describe, expect, test } from "bun:test";
import { addMatterIntent, createMatter, linkEntity, mergeMatters, setMatterStatus } from "../../pi/matters/matterStore.ts";
import { useTestDatabase } from "../../testing/harness.ts";
import { createRouter } from "../router.ts";
import { registerPiMattersRoutes } from "./piMattersApi.ts";

const open = useTestDatabase("matters-api-");

describe("matters API", () => {
  test("lists open matters and reads one through a merge", async () => {
    const db = await open();
    const router = createRouter();
    registerPiMattersRoutes(router, { database: db });
    const keep = createMatter(db, { title: "部署 Dev", originKind: "inbox_chat" });
    const dup = createMatter(db, { title: "重复", originKind: "issue" });
    const done = createMatter(db, { title: "已结", originKind: "owner_chat" });
    setMatterStatus(db, done.id, "done");
    addMatterIntent(db, { matterId: keep.id, kind: "original", requester: "dingtalk:mh", rawQuote: "部署 dev", sourceText: "合到 app-dev 部署 dev 看看" });
    linkEntity(db, { matterId: dup.id, entityType: "issue", entityId: 1216, role: "execution" });
    mergeMatters(db, dup.id, keep.id);

    const list = await (await router.handle(new Request("http://x/api/pi/matters"))).json() as { matters: Array<{ id: number }> };
    expect(list.matters.map((matter) => matter.id)).toEqual([keep.id]);
    const all = await (await router.handle(new Request("http://x/api/pi/matters?all=1"))).json() as { matters: unknown[] };
    expect(all.matters).toHaveLength(2);

    const view = await (await router.handle(new Request(`http://x/api/pi/matters/${dup.id}`))).json() as { matter: { id: number; intents: unknown[]; links: Array<{ entity_id: string }> } };
    expect(view.matter.id).toBe(keep.id);
    expect(view.matter.intents).toHaveLength(1);
    expect(view.matter.links.map((link) => link.entity_id)).toEqual(["1216"]);
    expect((await router.handle(new Request("http://x/api/pi/matters/999"))).status).toBe(404);
    expect((await router.handle(new Request("http://x/api/pi/matters/abc"))).status).toBe(400);
  });
});
