@Tags(['golden'])
library;

import 'package:flutter/widgets.dart';
import 'package:flutter_test/flutter_test.dart';

import '../issue_board_test.dart' show openBoard;
import 'golden_fonts.dart';

void main() {
  final cjk = goldenCjkFont();
  setUpAll(() => loadGoldenFonts(cjk));
  for (final brightness in Brightness.values) {
    final theme = brightness == Brightness.dark ? 'night' : 'day';
    testWidgets('42 stop unconfirmed $theme', (tester) async {
      await openBoard(tester, brightness: brightness, width: 420, running: true, stopError: 504);
      await tester.tap(find.text('修复登录超时'));
      await tester.pumpAndSettle();
      await tester.tap(find.text('停下并取消'));
      await tester.pumpAndSettle();
      expect(find.textContaining('未确认停下'), findsOneWidget);
      await expectLater(find.byType(WidgetsApp), matchesGoldenFile('goldens/42-stop-unknown-$theme.png'));
    }, skip: cjk == null);

    testWidgets('42 issue board $theme', (tester) async {
      await openBoard(tester, brightness: brightness);
      await expectLater(find.byType(WidgetsApp), matchesGoldenFile('goldens/42-board-$theme.png'));
      await tester.tap(find.text('修复登录超时'));
      await tester.pumpAndSettle();
      await expectLater(find.byType(WidgetsApp), matchesGoldenFile('goldens/42-issue-$theme.png'));
    }, skip: cjk == null);
  }
}
