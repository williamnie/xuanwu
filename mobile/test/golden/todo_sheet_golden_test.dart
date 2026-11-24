@Tags(['golden'])
library;
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import '../todo_sheet_test.dart' show FakeTodoApi, openTodos;
import 'golden_fonts.dart';

void main() {
  final cjk = goldenCjkFont();
  setUpAll(() => loadGoldenFonts(cjk));
  for (final brightness in Brightness.values) {
    final name = brightness == Brightness.dark ? 'night' : 'day';
    testWidgets('30 todo sheet $name', (tester) async {
      await openTodos(tester, FakeTodoApi(), brightness: brightness);
      await expectLater(find.byType(MaterialApp), matchesGoldenFile('goldens/30-todos-$name.png'));
    }, skip: cjk == null);
  }
}
