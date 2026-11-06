/**
 * 钉钉通讯录解析单测（personal-agent-experience 10.5）。全部是构造的 dws 输出。
 */
import { expect, test } from "bun:test";
import { directoryPerson, findString, personNodes, safeDirectoryId, userDetailArgs, userIdArgs } from "./directoryMap.ts";

test("reads the usual dws contact shapes without guessing missing fields", () => {
  const output = { result: [{ orgEmployeeModel: { userId: "u1", orgUserName: "孟浩", title: "前端开发", depts: [{ deptId: 10, deptName: "Web 组" }], managerUserId: "me" } }] };
  const nodes = personNodes(output);
  expect(nodes).toHaveLength(1);
  expect(directoryPerson(nodes[0])).toEqual({ user_id: "u1", name: "孟浩", title: "前端开发", departments: [{ id: "10", name: "Web 组" }], manager_user_id: "me" });
  expect(directoryPerson({ userid: "u2", deptIdList: [3, 4] })).toEqual({ user_id: "u2", name: "", title: "", departments: [{ id: "3", name: "" }, { id: "4", name: "" }], manager_user_id: "" });
  expect(personNodes({ data: { list: [{ userId: "a" }, { userId: "b" }] } })).toHaveLength(2);
  expect(findString({ data: { result: { userId: "deep" } } }, ["userId"])).toBe("deep");
});

test("ids go to dws as --flag=value and unsafe ids are refused", () => {
  expect(userIdArgs("$:LWCP_v1:$abc==")).toEqual(["contact", "user", "get-by-open-dingtalk-id", "--id=$:LWCP_v1:$abc==", "--format", "json"]);
  expect(userDetailArgs(["u1", "u2"])).toContain("--ids=u1,u2");
  expect(() => safeDirectoryId("a b")).toThrow();
  expect(() => safeDirectoryId("-rf")).toThrow();
});
