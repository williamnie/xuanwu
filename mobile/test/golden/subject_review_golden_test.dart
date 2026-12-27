@Tags(['golden'])
library;

import 'package:flutter/widgets.dart';
import 'package:flutter_test/flutter_test.dart';

import '../subject_review_test.dart' show openReviewSheet;
import 'golden_fonts.dart';

void main() {
  final cjk = goldenCjkFont();
  setUpAll(() => loadGoldenFonts(cjk));
  for (final brightness in Brightness.values) {
    final theme = brightness == Brightness.dark ? 'night' : 'day';
    testWidgets('43 subject review $theme', (tester) async {
      await openReviewSheet(tester, brightness: brightness);
      await expectLater(
        find.byType(WidgetsApp),
        matchesGoldenFile('goldens/43-subject-review-$theme.png'),
      );
    }, skip: cjk == null);
  }
}
