@Tags(['golden'])
library;

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:xuanwu_mobile/contract/owner_todos.dart';
import 'package:xuanwu_mobile/design/theme.dart';
import 'package:xuanwu_mobile/design/tokens.g.dart';
import 'package:xuanwu_mobile/features/thread/owner_todo_sheet.dart';
import 'package:xuanwu_mobile/state/owner_todo_state.dart';

import 'golden_fonts.dart';

void main() {
  final cjk = goldenCjkFont();
  setUpAll(() => loadGoldenFonts(cjk));
  for (final brightness in Brightness.values) {
    final theme = brightness == Brightness.dark ? 'night' : 'day';
    testWidgets('44 owner todos $theme', (tester) async {
      tester.view.devicePixelRatio = 1;
      tester.view.physicalSize = const Size(390, 844);
      addTearDown(tester.view.resetPhysicalSize);
      addTearDown(tester.view.resetDevicePixelRatio);
      await tester.pumpWidget(
        ProviderScope(
          overrides: [
            ownerTodoListProvider('today').overrideWith(
              (_) async => const OwnerTodoList(
                today: '2027-03-08',
                zone: 'Asia/Shanghai',
                todos: [
                  OwnerTodo(
                    key: 'todo:7',
                    version: 'fixture',
                    title: '核对导出接口说明',
                    day: '2027-03-08',
                    remindWall: '2027-03-08 15:00',
                    linked: false,
                    nudge: true,
                  ),
                ],
              ),
            ),
            ownerTodoActionsProvider.overrideWithValue(null),
          ],
          child: MaterialApp(
            debugShowCheckedModeBanner: false,
            theme: buildXwTheme(brightness),
            home: Scaffold(
              body: Builder(
                builder: (context) => TextButton(
                  onPressed: () => showOwnerTodos(context),
                  child: Text('今天要做', style: xwText(XwText.sub)),
                ),
              ),
            ),
          ),
        ),
      );
      await tester.tap(find.text('今天要做'));
      await tester.pumpAndSettle();
      expect(find.text('核对导出接口说明'), findsOneWidget);
      expect(find.textContaining('三天没动了'), findsOneWidget);
      await expectLater(
        find.byType(WidgetsApp),
        matchesGoldenFile('goldens/44-owner-todos-$theme.png'),
      );
    }, skip: cjk == null);
  }
}
