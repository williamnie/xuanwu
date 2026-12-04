/**
 * 群里本人说的一句话，是不是明显在回别人。收全部群消息之后，「本人说过话」不等于「这件事回过了」。
 * 只认写明了的：@ 了人或引用了别人的消息，而其中没有这件事的发送方。没写明对谁说的，按回了算。
 */
const QUOTE = /\n?> 引用 ([^：\n]{1,60})：/;
const MENTION = /@([^\s@,，。:：、]{1,40})/g;

export function repliesToSomeoneElse(reply: { content: string; actor: string }, senders: readonly string[]): boolean {
  const names = senders.filter(Boolean);
  if (names.length === 0) return false;
  const quote = QUOTE.exec(reply.content);
  const said = quote ? reply.content.slice(0, quote.index) : reply.content;
  const addressed = [...said.matchAll(MENTION)].map((match) => match[1]!);
  // 引用自己的话是在补充，不算对某个人说。
  if (quote && !sameName(quote[1]!, reply.actor)) addressed.push(quote[1]!);
  return addressed.length > 0 && !addressed.some((name) => names.some((sender) => sameName(name, sender)));
}

/** 「张三」和「San 张三」是同一个人：整名相同，或按空格拆开后有一段相同。 */
function sameName(a: string, b: string): boolean {
  const parts = (value: string) => value.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const left = parts(a);
  const right = parts(b);
  if (left.length === 0 || right.length === 0) return false;
  return left.join(" ") === right.join(" ") || left.some((part) => part.length >= 2 && right.includes(part));
}
