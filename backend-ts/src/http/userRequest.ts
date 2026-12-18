import { bt } from "../i18n/text.ts";
import { cleanString } from "../util/values.ts";
import { HttpError } from "./errors.ts";

/** 往电脑上装程序只接受用户在页面上点；带托管标记的执行者一律 403。 */
export function requireUserRequest(request: Request): void {
  if (cleanString(request.headers.get("x-xuanwu-managed-execution")) === "1") throw new HttpError(403, bt("b.http.userRequest.1"));
}
