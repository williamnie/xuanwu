import 'dart:convert';
import 'dart:io';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:xuanwu_mobile/contract/app_contract.dart';
import 'package:xuanwu_mobile/data/feed_repository.dart';
import 'fixtures/thread_screen_harness.dart';

Json skillJson() => jsonDecode(File('contract/fixtures/skill_candidate_card.json').readAsStringSync()) as Json;
class SkillRepo extends DemoFeedRepository {
  SkillRepo() : super(page: FeedPage.fromJson({'contract':'app.v1', 'items':[
    {'type':'card', 'id':'proposal:skill-candidate-1', 'at':'2026-11-18T08:00:00Z', 'card':skillJson()}
  ], 'status':{'waiting':1,'running':0}}));
  final calls = <CardDecisionRequest>[];
  @override
  Future<void> decide(AppCard card, CardDecisionRequest request) async { calls.add(request); }
}
void main() {
  test('skill candidate round trips and deletes without inbox reasons', () {
    final card = AppCard.fromJson(skillJson());
    expect(card.toJson(), skillJson());
    expect(card.isSkillCandidate, isTrue);
    expect(card.rejectsWithoutReason, isTrue);
  });
  for (final brightness in Brightness.values) {
    testWidgets('skill candidate shows its own section and only skill actions at 320px $brightness', (tester) async {
      final repo = SkillRepo();
      await pumpThread(tester, repo, brightness: brightness, size: const Size(320, 700));
      await tester.pump(const Duration(seconds: 1));
      expect(find.text('玄武想学 · 新技能'), findsWidgets);
      expect(find.textContaining('不是要你办的事'), findsOneWidget);
      expect(find.text('玄武想学会的做法'), findsOneWidget);
      expect(find.text('留下').hitTestable(), findsOneWidget);
      expect(find.text('改一下').hitTestable(), findsOneWidget);
      expect(find.text('删除').hitTestable(), findsOneWidget);
      for (final inboxReason in ['我已处理', '不用做 · 分错了', '记成待办']) {
        expect(find.text(inboxReason), findsNothing);
      }
      expect(tester.takeException(), isNull);
      await tester.tap(find.text('删除').hitTestable());
      await tester.pumpAndSettle();
      expect(repo.calls.single.decision, Decision.reject);
      expect(repo.calls.single.reason, isNull);
    });
  }
}
