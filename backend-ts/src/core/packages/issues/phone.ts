import { checkAppContract } from "../../../app/appContract.ts";
import type { AppIssueDetail, AppIssueList, AppIssueMove } from "../../../app/appIssuesContract.ts";
import type { Phone, PhoneDevice } from "../../package.ts";
import { Refused } from "../../turn.ts";
import type { Board, BoardDetail, BoardIssue, Issue } from "./issues.ts";

// 列表只放看板上的短句。正文、结果和各轮提交点开再拿。
const summary = ({ id, title, status, project, machine, running, note, then }: BoardIssue) =>
  ({ id, title, status, project, machine, running, note, then });
const version = (one: Issue) => `${one.rev}:${one.status}:${one.updated}`;

export function issuePhone(
  board: () => Board, get: (id: number) => Issue, card: (one: Issue) => BoardIssue,
  detail: (one: Issue) => BoardDetail, move: (ids: number[], to: AppIssueMove["to"], device: PhoneDevice) => Promise<void>,
): Phone {
  return {
    cards: () => [],
    async press() { throw new Refused("看板上没有这张卡"); },
    async ask(path, body, device) {
      if (!body && path === "issues") return { value: { issues: board().issues.map(summary) } satisfies AppIssueList };
      const match = (body ? /^issues\/([1-9]\d*)\/move$/ : /^issues\/([1-9]\d*)$/).exec(path);
      if (!match) return;
      const one = get(Number(match[1]));
      if (body) {
        if (!device || checkAppContract("app.issue_move.v1", body).length) throw new Refused("只能挪到排队、待定或取消");
        if (version(one) !== body.version) throw new Refused("这件事变过了，请刷新后再决定");
        await move([one.id], (body as AppIssueMove).to, device);
        return { value: { ok: true } };
      }
      const { body: text, result, commits } = detail(one);
      return { value: { issue: summary(card(one)), version: version(one), body: text, result, commits } satisfies AppIssueDetail };
    },
  };
}
