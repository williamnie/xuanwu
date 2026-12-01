@Tags(['golden'])
library;

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:xuanwu_mobile/data/thread_demo_repository.dart';
import 'package:xuanwu_mobile/l10n/l10n.dart';

import '../fixtures/thread_screen_harness.dart';
import 'golden_fonts.dart';

/// 英文界面的一条流：hub 系统语言是英文时，卡片类型、按钮和演示内容都换成英文，版式不变形。
void main() {
  final cjk = goldenCjkFont();
  setUpAll(() => loadGoldenFonts(cjk));
  tearDown(() => appLanguage.value = 'zh-CN');

  for (final brightness in Brightness.values) {
    final theme = brightness == Brightness.dark ? 'night' : 'day';
    testWidgets('25 thread in English ($theme)', (tester) async {
      appLanguage.value = 'en-US';
      final repo = ThreadDemoRepository(decisionDelay: Duration.zero, clock: () => DateTime(2026, 11, 9, 14, 24));
      await pumpThread(tester, repo, brightness: brightness);
      await tester.pump(const Duration(seconds: 1));
      await tester.pumpAndSettle();
      // 回复卡靠 intent 认出来：主按钮显示去向，而不是原始的 Send。
      expect(find.textContaining('Send to'), findsOneWidget);
      expect(find.text('Your call · reply'), findsOneWidget);
      expect(find.textContaining(RegExp(r'[一-鿿]')), findsNothing);
      await expectLater(find.byType(MaterialApp), matchesGoldenFile('goldens/25-thread-en-$theme.png'));
    }, skip: cjk == null);
  }
}
