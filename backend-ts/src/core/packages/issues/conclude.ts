import type { Conclusion } from "../../issueCompletion.ts";
import { Refused } from "../../turn.ts";
import type { Book } from "./book.ts";

export function conclude(book: Book, list: Conclusion[]) {
  book.tx(() => {
    for (const { issue, note, by, version } of list) {
      const current = book.get(issue.id);
      if (issue.rev !== current.rev || current.status !== issue.status || current.updated !== issue.updated ||
          current.job !== issue.job || current.deliveryId !== issue.deliveryId || current.deliveryVersion !== issue.deliveryVersion ||
          by === "程序" && book.chat.owns(current) && !book.chat.attached(current))
        throw new Refused(`#${issue.id} 已经变了。`);
      book.chat.detach(issue.id);
      book.set(issue.id, { status: "done", note, result: note + (current.result ? "\n\n原执行记录\n" + current.result : ""),
        waiting: "", checking: null, queued: null, deliveryVersion: version ?? current.deliveryVersion });
      book.log(issue.id, by, "已完成。" + note);
    }
  });
}
