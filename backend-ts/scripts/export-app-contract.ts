/**
 * 把 `src/app/appContract.ts` 导出为 `mobile/contract/app.v1.schema.json`（ADR-XW-0099 第 5 节）。
 *
 *   bun run scripts/export-app-contract.ts          # 写文件
 *   bun run scripts/export-app-contract.ts --check  # 只比较，不一致时退出码 1
 */
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { APP_CONTRACT, APP_CONTRACT_SCHEMAS } from "../src/app/appContract.ts";

export const APP_CONTRACT_EXPORT_PATH = fileURLToPath(new URL("../../mobile/contract/app.v1.schema.json", import.meta.url));

export function renderAppContract(): string {
  const document = {
    $comment: "生成文件，勿手改。来源 backend-ts/src/app/appContract.ts；运行 bun run scripts/export-app-contract.ts 重新生成。",
    contract: APP_CONTRACT,
    schemas: JSON.parse(JSON.stringify(APP_CONTRACT_SCHEMAS))
  };
  return `${JSON.stringify(document, null, 2)}\n`;
}

if (import.meta.main) {
  const rendered = renderAppContract();
  if (process.argv.includes("--check")) {
    let current = "";
    try { current = readFileSync(APP_CONTRACT_EXPORT_PATH, "utf8"); } catch { /* 视为不一致 */ }
    if (current !== rendered) {
      console.error(`${APP_CONTRACT_EXPORT_PATH} is stale; run bun run scripts/export-app-contract.ts`);
      process.exit(1);
    }
  } else {
    writeFileSync(APP_CONTRACT_EXPORT_PATH, rendered);
    console.log(`wrote ${APP_CONTRACT_EXPORT_PATH}`);
  }
}
