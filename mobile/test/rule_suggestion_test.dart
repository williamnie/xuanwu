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
  @override
  Future<void> decide(AppCard card, CardDecisionRequest request) async { calls.add(request); }
}
void main() {
  test('rule suggestion round trips and rejects without inbox reasons', () {
    final card = AppCard.fromJson(ruleJson());
    expect(card.toJson(), ruleJson());
    expect(card.rejectsWithoutReason, isTrue);
    expect(card.needsYou, isTrue);
  });
  for (final brightness in Brightness.values) {
    testWidgets('rule original, evidence and buttons at 320px $brightness', (tester) async {
      final repo = RuleRepo();
      await pumpThread(tester, repo, brightness: brightness, size: const Size(320, 700));
      await tester.pump(const Duration(seconds: 1));
      expect(find.text('以后支付值班群的部署通知不用建任务'), findsWidgets);
      expect(find.text('记下这条规矩').hitTestable(), findsOneWidget);
      expect(find.text('不对').hitTestable(), findsOneWidget);
      await tester.tap(find.text('为什么现在叫你'));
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
