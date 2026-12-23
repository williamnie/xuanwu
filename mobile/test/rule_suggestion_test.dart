import 'dart:convert';
import 'dart:io';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:xuanwu_mobile/contract/app_contract.dart';
import 'package:xuanwu_mobile/data/feed_repository.dart';
import 'fixtures/thread_screen_harness.dart';

Json ruleJson() => jsonDecode(File('contract/fixtures/rule_suggestion_card.json').readAsStringSync()) as Json;
class RuleRepo extends DemoFeedRepository {
  RuleRepo() : super(page: FeedPage.fromJson({'contract':'app.v1', 'items':[
    {'type':'card', 'id':'rule:1', 'at':'2026-11-16T07:30:00Z', 'card':ruleJson()}
  ], 'status':{'waiting':1,'running':0}}));
  final calls = <CardDecisionRequest>[];
  final questions = <SayRequest>[];
  @override
  Future<void> say(String text, {AppCard? card}) async {
    questions.add(SayRequest(text, card: card));
    await super.say(text, card: card);
  }
  @override
  Future<void> decide(AppCard card, CardDecisionRequest request) async { calls.add(request); }
}
void main() {
  testWidgets('问玄武留在对话并带上规矩引用，追问不需要关键词', (tester) async {
    final repo = RuleRepo();
    await pumpThread(tester, repo);
    final ask = find.text('问玄武');
    await tester.ensureVisible(ask);
    await tester.tap(ask);
    await tester.pumpAndSettle();
    final sample = jsonDecode(File('contract/fixtures/say_about_card.json').readAsStringSync()) as Json;
    final question = sample['text'] as String;
    await speakToXuanwu(tester, question);
    expect(repo.questions.single.toJson(), sample);
    expect(find.text(question).hitTestable(), findsOneWidget);
    // 0-Tab 单信息流中，提问后卡片仍保留在信息流上方可见。
    expect(find.text('记下这条规矩'), findsOneWidget);
    await speakToXuanwu(tester, '第二条也算吗？');
    expect(repo.questions.last.card?.id, 'rule:1');
    await tester.tap(find.byTooltip('去掉引用'));
    await tester.pumpAndSettle();
    await speakToXuanwu(tester, '换个话题');
    expect(repo.questions.last.card, isNull);
    expect(repo.calls, isEmpty);
  });
  test('rule suggestion round trips and rejects without inbox reasons', () {
    final card = AppCard.fromJson(ruleJson());
    expect(card.toJson(), ruleJson());
    expect(card.rejectsWithoutReason, isTrue);
    expect(card.needsYou, isTrue);
  });
  test('a to-do offer is declined without asking for a reason', () {
    AppCard card(String id) => AppCard.fromJson({
      ...ruleJson(),
      'id': id,
      'subject_ref': {'type': 'inbox_decision', 'id': id},
    });
    expect(card('todo-offer:7').rejectsWithoutReason, isTrue);
    expect(card('todo:7').rejectsWithoutReason, isFalse);
  });
  for (final brightness in Brightness.values) {
    testWidgets('rule original, evidence and buttons at 320px $brightness', (tester) async {
      final repo = RuleRepo();
      await pumpThread(tester, repo, brightness: brightness, size: const Size(320, 700));
      await tester.pump(const Duration(seconds: 1));
      expect(find.text('以后支付值班群的部署通知不用建任务'), findsWidgets);
      expect(find.text('记下这条规矩').hitTestable(), findsOneWidget);
      expect(find.text('不对').hitTestable(), findsOneWidget);
      await tester.tap(find.text('为什么提醒你'));
      await tester.pumpAndSettle();
      expect(find.textContaining('11 月 14 日'), findsWidgets);
      expect(tester.takeException(), isNull);
      await tester.tap(find.text('不对').hitTestable());
      await tester.pumpAndSettle();
      expect(repo.calls.single.decision, Decision.reject);
      expect(repo.calls.single.reason, isNull);
    });
  }
}
