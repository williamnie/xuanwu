@Tags(['golden'])
library;

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import '../fixtures/soul_card_feed.dart';
import '../fixtures/thread_screen_harness.dart';
import 'golden_fonts.dart';

void main() {
  final cjk = goldenCjkFont();
  setUpAll(() => loadGoldenFonts(cjk));
  for (final brightness in Brightness.values) {
    final theme = brightness == Brightness.dark ? 'night' : 'day';
    testWidgets('Soul proposal ($theme)', (tester) async {
      await pumpThread(tester, SoulCardFeed(), brightness: brightness);
      await tester.pump(const Duration(seconds: 1));
      await tester.pumpAndSettle();
      await expectLater(find.byType(MaterialApp), matchesGoldenFile('goldens/27-soul-$theme.png'));
    }, skip: cjk == null);
  }
}
