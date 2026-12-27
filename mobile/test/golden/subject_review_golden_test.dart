@Tags(['golden'])
library;

import 'package:flutter/widgets.dart';
import 'package:xuanwu_mobile/l10n/l10n.dart';
import 'package:flutter_test/flutter_test.dart';

import '../subject_review_test.dart' show openReviewSheet;
import '../thread_decision_test.dart' show openWatchChoice;
import 'golden_fonts.dart';

void main() {
  final cjk = goldenCjkFont();
  setUpAll(() => loadGoldenFonts(cjk));
  for (final brightness in Brightness.values) {
    final theme = brightness == Brightness.dark ? 'night' : 'day';
    testWidgets('48 watch pick $theme', (tester) async {
      tester.view.devicePixelRatio = 1;
      tester.view.physicalSize = const Size(390, 844);
      addTearDown(tester.view.reset);
      await openWatchChoice(tester, brightness);
      await tester.pump(const Duration(seconds: 1));
      await expectLater(
        find.byType(WidgetsApp),
        matchesGoldenFile('goldens/48-watch-pick-$theme.png'),
      );
    }, skip: cjk == null);
    for (final mode in ['takeover', 'watch']) {
      testWidgets('47 $mode $theme', (tester) async {
        await openReviewSheet(tester, brightness: brightness);
        await tester.tap(find.text(tr('m.subject_review.$mode')));
        await tester.pumpAndSettle();
        await expectLater(
          find.byType(WidgetsApp),
          matchesGoldenFile('goldens/47-$mode-$theme.png'),
        );
      }, skip: cjk == null);
    }
    testWidgets('43 subject review $theme', (tester) async {
      await openReviewSheet(tester, brightness: brightness);
      await expectLater(
        find.byType(WidgetsApp),
        matchesGoldenFile('goldens/43-subject-review-$theme.png'),
      );
    }, skip: cjk == null);
  }
}
