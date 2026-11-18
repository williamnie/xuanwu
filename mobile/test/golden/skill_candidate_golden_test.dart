@Tags(['golden'])
library;
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import '../fixtures/thread_screen_harness.dart';
import '../skill_candidate_test.dart' show SkillRepo;
import 'golden_fonts.dart';
void main() {
  final cjk = goldenCjkFont();
  setUpAll(() => loadGoldenFonts(cjk));
  for (final brightness in Brightness.values) {
    testWidgets('skill candidate ${brightness.name}', (tester) async {
      await pumpThread(tester, SkillRepo(), brightness: brightness);
      await tester.pump(const Duration(seconds: 1));
      await tester.pumpAndSettle();
      await expectLater(find.byType(MaterialApp), matchesGoldenFile('goldens/29-skill-${brightness.name}.png'));
    }, skip: cjk == null);
  }
}
