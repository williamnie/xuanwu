import type { BoardIssue } from "../../../backend-ts/src/core/packages/issues/issues.ts";
import type { IssueDraft, IssueDraftSlot } from "../../../backend-ts/src/core/web/newIssue.ts";
import { tag } from "../../../backend-ts/src/core/web/dom.ts";
import { ui } from "./ui.ts";

function confirmCancellation(issues: BoardIssue[]): Promise<boolean> {
  const back = tag("button", "ds-btn", { type: "button" }, ui("返回", "Go back"));
  const confirm = tag("button", "ds-btn ds-btn--danger", { type: "button" }, ui("确认取消", "Confirm cancellation"));
  const dialog = tag("dialog", "lab-issue-dialog", { "aria-labelledby": "cancel-selected" },
    tag("div", "lab-gate", {},
      tag("h1", "", { id: "cancel-selected" }, ui(`取消这 ${issues.length} 个任务？`, `Cancel these ${issues.length} tasks?`)),
      ...issues.map(one => tag("div", "lab-journal", {}, tag("span", "", {}, `#${one.id} · ${one.project} · ${one.title}`))),
      tag("footer", "lab-actions", {}, back, confirm)));
  document.getElementById("app")!.append(dialog);
  return new Promise(resolve => {
    back.onclick = () => dialog.close();
    confirm.onclick = () => dialog.close("cancel-tasks");
    dialog.onclose = () => { dialog.remove(); resolve(dialog.returnValue === "cancel-tasks"); };
    dialog.showModal();
    back.focus();
  });
}

/** 草稿只在这次打开的工作台里保存。切换筛选项目或中枢，不带走另一处的内容。 */
export function desktopIssues() {
  let owner: string | undefined;
  const drafts = new Map<string, IssueDraft>();
  return {
    confirmCancellation,
    chatLabel: () => ui("问玄武", "Ask Xuanwu"),
    draftFor(instance: string | undefined, filter: string): IssueDraftSlot {
      if (instance !== owner) { drafts.clear(); owner = instance; }
      return {
        preferenceKey: `xuanwu:${instance ?? ""}:issue-project`,
        value: drafts.get(filter),
        save(draft) {
          if (owner !== instance) return;
          if (draft) drafts.set(filter, draft);
          else drafts.delete(filter);
        },
        discard: ui("放弃草稿", "Discard draft"),
        missingImages: ui("有图片没上传完，请重新添加。", "Some images did not finish uploading. Add them again."),
        changedTarget: ui("原来的项目、电脑或助手已不可用，请重新选择。", "The project, computer or agent is unavailable. Choose again."),
      };
    },
  };
}
