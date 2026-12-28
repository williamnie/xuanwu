@Tags(['golden'])
library;

import 'package:flutter/widgets.dart';
import 'package:flutter_test/flutter_test.dart';

import '../delivery_next_test.dart' show openDelivery;
import '../subject_recovery_test.dart' show openMissingRequest;
import 'golden_fonts.dart';

void main() {
  final cjk = goldenCjkFont();
  setUpAll(() => loadGoldenFonts(cjk));
  for (final brightness in Brightness.values) {
    final theme = brightness == Brightness.dark ? 'night' : 'day';
    testWidgets('49 delivery choices $theme', (tester) async {
      await openDelivery(tester, brightness);
      await expectLater(
        find.byType(WidgetsApp),
        matchesGoldenFile('goldens/49-delivery-choices-$theme.png'),
      );
    }, skip: cjk == null);
    testWidgets('50 missing receipt $theme', (tester) async {
      tester.view.devicePixelRatio = 1;
      tester.view.physicalSize = const Size(390, 844);
      addTearDown(tester.view.reset);
      await openMissingRequest(tester, brightness);
      await expectLater(
        find.byType(WidgetsApp),
        matchesGoldenFile('goldens/50-missing-receipt-$theme.png'),
      );
    }, skip: cjk == null);
  }
}
