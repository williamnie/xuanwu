import { ui } from "./ui.ts";

export function petStatus(pet: { paired: boolean; visible: boolean; connection: { state: string; message: string } }) {
  const { state, message } = pet.connection;
  const status = state === "online" ? ui("已连接", "Connected")
    : state === "away" ? ui("暂时离开", "Away")
    : state === "off" ? "" : state === "error" ? message || ui("连接失败", "Disconnected")
    : ui("正在连接", "Connecting");
  return [
    pet.paired ? ui("已配对", "Paired") : ui("未配对", "Not paired"),
    pet.visible ? ui("已显示", "Visible") : ui("未显示", "Hidden"),
    status,
  ].filter(Boolean).join(" · ");
}
