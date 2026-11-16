import { expect, test } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import InboxItemCard from './InboxItemCard.jsx';
import { inboxCardActions, inboxActionSuccess } from './inboxItemsModel.js';
const card = {kind:'rule_suggestion', attention_item_id:1, title:'以后部署通知不用建任务',summary:'依据：两次驳回部署通知'};
test('rule card shows exact rule, evidence and confirmation buttons', () => {
  const html = renderToStaticMarkup(<InboxItemCard inbox={card} />);
  for (const text of [card.title, card.summary, '记下这条规矩', '不对']) expect(html).toContain(text);
  expect(inboxCardActions(card).map(action => action.id)).toEqual(['accept', 'decline']);
});
test('rule response feedback says remembered or cooldown, not autonomy', () => {
  expect(inboxActionSuccess('rule_suggestion', 'accept')).toBe('已记下这条规矩');
  expect(inboxActionSuccess('rule_suggestion', 'decline')).toBe('七天内不再提这条规矩');
});
