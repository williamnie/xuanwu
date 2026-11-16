import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:xuanwu_mobile/contract/app_contract.dart';
import 'package:xuanwu_mobile/data/feed_repository.dart';
import 'package:xuanwu_mobile/design/fact_value.dart';
import 'package:xuanwu_mobile/design/markdown.dart';
import 'package:xuanwu_mobile/design/theme.dart';

import 'fixtures/plan_markdown.dart';
import 'fixtures/thread_screen_harness.dart';

void main() {
  for (final delivered in [false, true]) {
    testWidgets('thread facts render Markdown delivered=$delivered', (
      tester,
    ) async {
      final card = planCard(delivered: delivered);
      final repo = DemoFeedRepository(
        page: FeedPage.fromJson({
          'contract': 'app.v1',
          'status': {'waiting': 1, 'running': 0, 'state_text': '等你'},
          'items': [
            {
              'type': 'card',
              'id': card.id,
              'at': card.updatedAt,
              'card': card.toJson(),
            },
          ],
        }),
      );
      await pumpThread(tester, repo);
      if (delivered) {
        await tester.tap(find.text(card.headline));
        await tester.pumpAndSettle();
      }
      expect(find.byType(FactValue), findsWidgets);
      expect(find.text('一句话目标'), findsOneWidget);
      expect(find.text('展开全文'), findsOneWidget);
      expect(tester.takeException(), isNull);
    });
  }
  for (final brightness in Brightness.values) {
    testWidgets('fact preview at 320px large font $brightness', (tester) async {
      await tester.pumpWidget(
        MaterialApp(
          theme: buildXwTheme(brightness),
          home: Scaffold(
            body: SingleChildScrollView(
              child: SizedBox(
                width: 320,
                child: MediaQuery(
                  data: const MediaQueryData(
                    textScaler: TextScaler.linear(1.6),
                  ),
                  child: FactValue(value: planBody),
                ),
              ),
            ),
          ),
        ),
      );
      await tester.pumpAndSettle();
      expect(find.text('展开全文'), findsOneWidget);
      final collapsed = tester.getSize(find.byType(FactValue)).height;
      await tester.ensureVisible(find.text('展开全文'));
      await tester.tap(find.text('展开全文'));
      await tester.pumpAndSettle();
      expect(
        tester.getSize(find.byType(FactValue)).height,
        greaterThan(collapsed),
      );
      await tester.ensureVisible(find.text('收起全文'));
      await tester.tap(find.text('收起全文'));
      await tester.pumpAndSettle();
      expect(tester.getSize(find.byType(FactValue)).height, collapsed);
      expect(tester.takeException(), isNull);
    });
  }
  testWidgets('short plain fact stays plain and short Markdown has no toggle', (
    tester,
  ) async {
    await tester.pumpWidget(
      MaterialApp(
        theme: buildXwTheme(Brightness.light),
        home: const Scaffold(
          body: Column(
            children: [
              FactValue(label: '项目', value: 'xuanwu'),
              FactValue(value: '**确认**'),
            ],
          ),
        ),
      ),
    );
    await tester.pumpAndSettle();
    expect(find.text('项目 · xuanwu'), findsOneWidget);
    expect(find.byType(XwMarkdown), findsOneWidget);
    expect(find.text('展开全文'), findsNothing);
  });

  testWidgets('one-line Markdown fact keeps label inline and caller colour', (
    tester,
  ) async {
    const grey = Color(0xFF777777);
    await tester.pumpWidget(
      MaterialApp(
        theme: buildXwTheme(Brightness.light),
        home: const Scaffold(
          body: FactValue(
            label: '范围',
            value: 'Issue #1105 和 **手机**',
            style: TextStyle(fontSize: 13, color: grey),
          ),
        ),
      ),
    );
    await tester.pumpAndSettle();
    expect(find.text('范围'), findsNothing);
    final rich = find.byWidgetPredicate(
      (w) => w is RichText && w.text.toPlainText() == '范围 · Issue #1105 和 手机',
    );
    expect(rich, findsOneWidget);
    final colors = <Color?>{};
    tester.widget<RichText>(rich).text.visitChildren((span) {
      if (span is TextSpan && (span.text ?? '').isNotEmpty) {
        colors.add(span.style?.color);
      }
      return true;
    });
    expect(colors, {grey});
  });
}
