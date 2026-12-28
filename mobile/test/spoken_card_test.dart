import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:xuanwu_mobile/contract/app_contract.dart';
import 'package:xuanwu_mobile/data/feed_repository.dart';
import 'package:xuanwu_mobile/design/markdown.dart';

import 'fixtures/thread_screen_harness.dart';

/// 玄武来商量一件事：它的话当话念，选项点一下就算答了，不用先选再点「回答」。
const _ask = '下午你反馈的 480p 那个问题，张三说修好了。是我直接去测，还是先在群里问问？';

class SpokenFeed extends DemoFeedRepository {
  SpokenFeed(this.card)
    : super(
        clock: () => DateTime(2026, 12, 28, 18, 50),
        page: FeedPage(
          items: [CardItem(id: card.id, at: card.updatedAt, card: card)],
          status: const AppStatus(waiting: 1, running: 0),
        ),
      );
  final AppCard card;
  final requests = <CardDecisionRequest>[];
  @override
  Future<void> decide(AppCard card, CardDecisionRequest request) async => requests.add(request);
}

AppCard spoken({bool choices = true}) => AppCard.fromJson({
  'schema': 'app.card.v1',
  'id': choices ? 'subject-question:T1:v' : 'A1',
  'kind': 'decide',
  'tone': 'xuanwu',
  'label': '玄武',
  'intent': choices ? 'subject_question' : 'confirm',
  'subject_ref': {'type': choices ? 'work' : 'action_proposal', 'id': choices ? 'T1' : 'A1'},
  'headline': _ask,
  if (!choices) 'body': '项目甲 1.2.5 上生产',
  if (choices) 'choices': [
    {'id': 'q1-1', 'label': '你直接去测'},
    {'id': 'q1-2', 'label': '先在群里问问'},
  ],
  if (choices) 'default_choice': 'q1-1',
  'risk': choices ? 'low' : 'high',
  'primary': {'label': choices ? '回答' : '同意', 'decision': 'approve'},
  'secondary': [if (!choices) {'label': '不做', 'decision': 'reject'}],
  'updated_at': DateTime(2026, 12, 28, 18, 45).toUtc().toIso8601String(),
});

void main() {
  for (final brightness in Brightness.values) {
    testWidgets('选项点一下就答了，没有「回答」这一步 $brightness', (tester) async {
      final repo = SpokenFeed(spoken());
      await pumpThread(tester, repo, brightness: brightness);
      expect(find.byWidgetPredicate((w) => w is XwMarkdown && w.data == _ask), findsOneWidget);
      expect(find.text('回答'), findsNothing);
      expect(find.byIcon(Icons.circle_outlined), findsNothing);
      await tester.pump(const Duration(seconds: 1)); // 卡片初次出现的一秒防误触
      await tester.tap(find.text('先在群里问问'));
      await tester.pump(const Duration(milliseconds: 300));
      await tester.pumpAndSettle();
      expect(repo.requests.single.choiceId, 'q1-2');
      expect(tester.takeException(), isNull);
    });
  }

  testWidgets('只剩一条路：话在上，要做的在下，按钮照旧', (tester) async {
    final repo = SpokenFeed(spoken(choices: false));
    await pumpThread(tester, repo);
    expect(find.byWidgetPredicate((w) => w is XwMarkdown && w.data == _ask), findsOneWidget);
    expect(find.text('项目甲 1.2.5 上生产'), findsOneWidget);
    await tester.pump(const Duration(seconds: 1));
    await tester.tap(find.text('同意'));
    await tester.pump(const Duration(milliseconds: 300));
    await tester.pumpAndSettle();
    expect(repo.requests.single.decision, Decision.approve);
  });
}
