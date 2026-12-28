import { join } from "node:path";
import { mkdir } from "node:fs/promises";

const out = join(import.meta.dir, "../web/workspace");
const root = join(import.meta.dir, "../../..");
const ui = join(root, "backend-ts/src/core/web");
const theme = join(root, "docs/design-system");
const css = ["tokens", "components"]
  .map((n) => join(theme, n + ".css"))
  .concat(
    ["page", "shell", "workspace", "projectSettings"].map((n) => join(ui, n + ".css")),
    join(import.meta.dir, "desktop.css"),
    join(import.meta.dir, "panels.css"),
    join(import.meta.dir, "chrome.css"),
    join(import.meta.dir, "inbox.css"),
    join(import.meta.dir, "agents.css"),
  );
const bundle = await Bun.build({
  entrypoints: [join(import.meta.dir, "main.ts")],
  target: "browser",
  format: "iife",
  minify: true,
});
if (!bundle.success) throw new AggregateError(bundle.logs, "工作台打包失败");
await mkdir(out, { recursive: true });
await Bun.write(join(out, "app.js"), bundle.outputs[0]);
await Bun.write(join(out, "app.css"), (await Promise.all(css.map((file) => Bun.file(file).text()))).join("\n"));
