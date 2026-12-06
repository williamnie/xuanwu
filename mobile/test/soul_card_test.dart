import 'dart:convert';
import 'dart:io';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:xuanwu_mobile/contract/app_contract.dart';
import 'fixtures/soul_card_feed.dart';
import 'package:xuanwu_mobile/contract/soul_change.dart';
import 'package:xuanwu_mobile/design/theme.dart';
import 'package:xuanwu_mobile/features/thread/soul_change_view.dart';
import 'fixtures/thread_screen_harness.dart';

void main() {
  testWidgets('Soul long lines wrap at 320px with large text and literal markup', (tester) async {
    tester.view..devicePixelRatio = 1..physicalSize = const Size(320, 640);
    addTearDown(tester.view.reset);
    final text = '<script>保留原文</script>' * 40;
    await tester.pumpWidget(MaterialApp(theme: buildXwTheme(Brightness.light), home: MediaQuery(
      data: const MediaQueryData(textScaler: TextScaler.linear(1.5)),
      child: Scaffold(body: SingleChildScrollView(child: SoulChangeView(change: SoulChange(
        reason: '长文本', before: '', after: text, lines: [SoulChangeLine('added', text)],
      )))),
    )));
    expect(find.textContaining('<script>', findRichText: true), findsOneWidget);
    expect(tester.takeException(), isNull);
  });
  test('Soul additive contract round-trips', () {
    final json = jsonDecode(File('contract/fixtures/soul_card.json').readAsStringSync()) as Json;
    expect(AppCard.fromJson(json).toJson(), json);
  });
  for (final decision in [Decision.approve, Decision.reject]) {
    testWidgets('Soul shows line comparison and submits ${decision.name}', (tester) async {
      final repo = SoulCardFeed();
      await pumpThread(tester, repo, size: const Size(390, 844));
      await tester.pump(const Duration(seconds: 1));
      expect(find.text('记住用户希望先看结论'), findsOneWidget);
      expect(find.textContaining('− 先解释过程', findRichText: true), findsOneWidget);
      expect(find.textContaining('+ 先给结论', findRichText: true), findsOneWidget);
      await tester.tap(find.text(decision == Decision.approve ? '批准一次' : '拒绝'));
      await tester.pumpAndSettle();
      if (decision == Decision.reject) {
        await tester.tap(find.text('不用做 · 分错了'));
        await tester.pumpAndSettle();
      }
      expect(repo.decisions, [decision]);
      await tester.pump(const Duration(milliseconds: 200));
      expect(tester.takeException(), isNull);
    });
  }
}
