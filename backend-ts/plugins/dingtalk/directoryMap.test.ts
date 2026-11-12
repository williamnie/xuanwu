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

// DWS v1.0.63 实测结构的脱敏样本；姓名、账号和部门均为虚构。
const employee = {
  userId: "fake-user-01", orgUserId: "fake-org-user-01", orgUserName: "测试小林",
  orgMasterUserId: "fake-manager-01", orgMasterDisplayName: "测试小周",
  depts: [{ deptId: "fake-dept-01", deptName: "示例研发部", deptPathName: "示例公司/示例研发部" }],
};

test("reads user get orgEmployeeModel title, department and manager", () => {
  const output = { result: [{ orgEmployeeModel: { ...employee, orgTitle: "研发工程师", positions: ["开发"] } }] };
  expect(directoryPerson(personNodes(output)[0])).toEqual({
    user_id: "fake-user-01", name: "测试小林", title: "研发工程师",
    departments: [{ id: "fake-dept-01", name: "示例研发部" }], manager_user_id: "fake-manager-01",
  });
});

test("reads get-self without orgTitle and keeps its manager", () => {
  const output = { result: [{ orgEmployeeModel: employee }] };
  expect(directoryPerson(personNodes(output)[0])).toEqual({
    user_id: "fake-user-01", name: "测试小林", title: "",
    departments: [{ id: "fake-dept-01", name: "示例研发部" }], manager_user_id: "fake-manager-01",
  });
});

test("prefers org fields over legacy aliases regardless of property order", () => {
  const person = directoryPerson({ title: "旧职位", managerUserId: "old-manager",
    orgEmployeeModel: { ...employee, orgTitle: "新职位" } });
  expect(person.title).toBe("新职位");
  expect(person.manager_user_id).toBe("fake-manager-01");
});

test("falls back to the first readable position when orgTitle is empty", () => {
  for (const positions of [[null, " ", "开发工程师", "架构师"],
    [{ id: "position-01" }, { name: "开发工程师" }, { name: "架构师" }]]) {
    expect(directoryPerson({ orgEmployeeModel: { ...employee, orgTitle: " ", positions } }).title).toBe("开发工程师");
  }
  expect(directoryPerson({ positions: [null, {}, 42] }).title).toBe("");
  expect(directoryPerson({ orgTitle: " ", title: "旧职位", orgMasterUserId: "", managerUserId: "legacy" }))
    .toMatchObject({ title: "旧职位", manager_user_id: "legacy" });
});
