@Tags(['golden'])
library;

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:xuanwu_mobile/data/thread_demo_repository.dart';
import 'package:xuanwu_mobile/features/thread/thread_screen.dart';

import '../fixtures/thread_screen_harness.dart';
import 'golden_fonts.dart';

void main() {
  final cjk = goldenCjkFont();
  setUpAll(() => loadGoldenFonts(cjk));

  for (final brightness in Brightness.values) {
    final theme = brightness == Brightness.dark ? 'night' : 'day';
    for (final state in ['home', 'revise', 'failed']) {
      testWidgets('25 一条流 $state ($theme)', (tester) async {
        final repo = ThreadDemoRepository(
          decisionDelay: Duration.zero,
          clock: () => DateTime(2026, 11, 9, 14, 24),
        );
        await pumpThread(tester, repo, brightness: brightness);
        await tester.pump(const Duration(seconds: 1));
        if (state == 'revise') {
          await shortenDraft(tester);
          expect(find.text('撤销'), findsOneWidget);
        } else if (state == 'failed') {
          repo.inject(ThreadDemoFault.sendFailed);
          await tester.tap(find.text('发到支付值班群'));
          await tester.pumpAndSettle();
          expect(find.textContaining('没发出去'), findsOneWidget);
        }
        // 新卡或新版草稿先锁一秒，再等按钮的启用动画结束。
        await tester.pump(const Duration(seconds: 1));
        await tester.pumpAndSettle();
        final variant = state == 'home' ? '' : '-$state';
        await expectLater(
          find.byType(ThreadScreen),
          matchesGoldenFile('goldens/25-thread$variant-$theme.png'),
        );
      }, skip: cjk == null);
    }
  }
}
