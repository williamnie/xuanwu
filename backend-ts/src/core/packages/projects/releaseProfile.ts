import { type Static, Type } from "typebox";
import { Value } from "typebox/value";
import { Refused } from "../../turn.ts";

const name = Type.String({ pattern: "^[A-Za-z0-9][A-Za-z0-9_.-]{0,99}$" });
const config = { additionalProperties: false };
const save = Type.Object({
  remoteName: name, targetKey: Type.String({ pattern: "^[0-9a-f]{64}$" }),
  ref: Type.String({ pattern: "^refs/heads/[A-Za-z0-9_.\\-/]{1,500}$" }),
  trigger: Type.Union([Type.Literal("none"), Type.Literal("auto"), Type.Literal("manual"), Type.Literal("unknown")]),
  environment: Type.Optional(name),
  build: Type.Optional(Type.Object({ paths: Type.Array(Type.String({ minLength: 1, maxLength: 2048 }), { minItems: 1, maxItems: 100, uniqueItems: true }) }, config)),
  verify: Type.Optional(Type.Object({
    adapter: name, resource: name, checks: Type.Array(name, { minItems: 1, maxItems: 12, uniqueItems: true }),
  }, config)),
}, config);
export type ReleaseProfileInput = Static<typeof save>;

export function checkedReleaseProfile(input: unknown): ReleaseProfileInput {
  if (!Value.Check(save, input)) throw new Refused("请选明确的远端、完整分支和上线方式");
  if ((input.trigger === "auto" || input.trigger === "manual") && (!input.environment || !input.verify)) {
    throw new Refused("上线方式需要环境和已经登记的核对办法");
  }
  if (input.trigger === "manual" && !input.build?.paths.length) throw new Refused("单独上线要写清会进包的文件");
  if (input.build?.paths.some(path => path.includes("\\") || path.includes("\0") || path.split("/").some(part => !part || part === ".." || part === "." || part === ".git"))) {
    throw new Refused("打包文件要用仓库里的相对路径");
  }
  return input;
}
