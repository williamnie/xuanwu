@Tags(['golden'])
library;
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import '../fixtures/thread_screen_harness.dart';
import '../rule_suggestion_test.dart' show RuleRepo;
import 'golden_fonts.dart';
void main() {
  final cjk = goldenCjkFont();
  setUpAll(() => loadGoldenFonts(cjk));
  for (final brightness in Brightness.values) {
    testWidgets('rule suggestion ${brightness.name}', (tester) async {
      await pumpThread(tester, RuleRepo(), brightness:brightness);
      await tester.pump(const Duration(seconds:1));
      await tester.tap(find.text('为什么现在叫你'));
      await tester.pumpAndSettle();
      await expectLater(find.byType(MaterialApp), matchesGoldenFile('goldens/28-rule-${brightness.name}.png'));
    }, skip:cjk == null);
  }
}
