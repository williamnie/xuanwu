import type { SqlMigration } from "../migrations.ts";

/** 设备是什么客户端、跑在哪台电脑上：桌宠在线时，同一台电脑不再弹系统横幅（docs/design/desktop-pet.md B6）。 */
export const appDeviceClientMigration: SqlMigration = {
  id: "155_app_device_client",
  sql: `
alter table app_devices add column client text not null default '';
alter table app_devices add column host text not null default '';
`
};
