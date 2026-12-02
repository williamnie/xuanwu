@Tags(['golden'])
library;
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import '../todo_card_test.dart' show pumpTodoFeed, todoFeed;
import 'golden_fonts.dart';

void main() {
  final cjk = goldenCjkFont();
  setUpAll(() => loadGoldenFonts(cjk));
  for (final brightness in Brightness.values) {
    final name = brightness == Brightness.dark ? 'night' : 'day';
    testWidgets('34 todo card $name', (tester) async {
      await pumpTodoFeed(tester, todoFeed(withDecision: false), brightness: brightness);
      await tester.pump(const Duration(seconds: 1));
      await tester.pumpAndSettle();
      await expectLater(find.byType(MaterialApp), matchesGoldenFile('goldens/34-todo-card-$name.png'));
    }, skip: cjk == null);
  }
}
