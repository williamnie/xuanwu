import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:xuanwu_mobile/app/providers.dart';
import 'package:xuanwu_mobile/contract/app_contract.dart';
import 'package:xuanwu_mobile/features/thread/countdown_strip.dart';
import 'package:flutter/material.dart';

import 'fixtures/countdown_feed.dart';
import 'fixtures/thread_screen_harness.dart';

void main() {
  testWidgets('倒计时固定在输入框上方，不进对话流；露面只报一次，报了才开始数', (tester) async {
    final repo = CountdownFeed();
    await pumpThread(tester, repo);
    expect(find.descendant(of: find.byType(CountdownStrip), matching: find.text('发给 小雨：我晚到十分钟')), findsOneWidget);
    expect(find.text('发给 小雨：我晚到十分钟'), findsOneWidget);
    expect(find.text('准备开始'), findsOneWidget);
    expect(repo.shown, ['A1']);
    repo.start(const Duration(seconds: 10));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 300));
    expect(find.textContaining('秒后开始'), findsOneWidget);
    expect(repo.shown, ['A1']);
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets('同一动作暂停后放行，手机重新画出这轮倒数才再报一次', (tester) async {
    final repo = CountdownFeed();
    await pumpThread(tester, repo);
    repo.release();
    await tester.pumpAndSettle();
    expect(repo.shown, ['A1', 'A1']);
  });

  testWidgets('按取消直接提交拒绝，不问原因', (tester) async {
    final repo = CountdownFeed();
    await pumpThread(tester, repo);
    await tester.tap(find.byKey(const ValueKey('countdown-cancel-A1')));
    await tester.pump();
    expect(repo.decisions, [('A1', Decision.reject, null)]);
    repo.remove();
    await tester.pumpAndSettle();
    expect(find.byKey(const ValueKey('countdown-strip')), findsNothing);
  });

  testWidgets('App 不在眼前就不报，回来了再报', (tester) async {
    final repo = CountdownFeed(empty: true);
    await pumpThread(tester, repo);
    final container = ProviderScope.containerOf(tester.element(find.byType(CountdownStrip)));
    container.read(appForegroundProvider.notifier).set(false);
    await tester.pump();
    repo.add();
    await tester.pumpAndSettle();
    expect(repo.shown, isEmpty);
    container.read(appForegroundProvider.notifier).set(true);
    await tester.pumpAndSettle();
    expect(repo.shown, ['A1']);
  });

  testWidgets('没报上去就再报一次', (tester) async {
    final repo = CountdownFeed()..failShown = 1;
    await pumpThread(tester, repo);
    await tester.pump(const Duration(seconds: 2));
    await tester.pump();
    expect(repo.shown, ['A1', 'A1']);
  });

  testWidgets('手机的钟跟电脑差了一分钟，剩几秒也不会错', (tester) async {
    final repo = CountdownFeed()..ahead = const Duration(minutes: 1);
    await pumpThread(tester, repo);
    repo.start(const Duration(seconds: 70));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 300));
    final text = tester.widget<Text>(find.textContaining('秒后开始')).data!;
    expect(int.parse(RegExp(r'\d+').firstMatch(text)!.group(0)!), lessThanOrEqualTo(10));
    await tester.pumpWidget(const SizedBox());
  });

  test('点了才做的卡不问分拣原因；倒计时的截止时间能往返', () {
    final json = countdownCard(expiresAt: '2026-12-24T10:00:10.000Z');
    expect(AppCard.fromJson(json).isCountdown, isTrue);
    expect(AppCard.fromJson(json).toJson(), json);
    expect(AppCard.fromJson({...countdownCard(), 'intent': 'confirm'}).rejectsWithoutReason, isTrue);
  });
}
