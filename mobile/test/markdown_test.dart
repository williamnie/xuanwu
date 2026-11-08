import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:xuanwu_mobile/design/markdown.dart';
import 'package:xuanwu_mobile/design/theme.dart';
import 'package:xuanwu_mobile/design/widgets.dart';

import 'fixtures/markdown_sample.dart';

Future<void> pumpMarkdown(
  WidgetTester tester,
  String text, {
  Future<bool> Function(Uri)? open,
}) async {
  await tester.pumpWidget(
    MaterialApp(
      theme: buildXwTheme(Brightness.dark),
      home: Scaffold(
        body: SingleChildScrollView(
          child: Padding(
            padding: const EdgeInsets.all(16),
            child: XwMarkdown(data: text, openLink: open),
          ),
        ),
      ),
    ),
  );
  await tester.pumpAndSettle();
}

void main() {
  testWidgets(
    'GFM headings, lists, table, code, inline code and image alt render without loading images',
    (tester) async {
      await pumpMarkdown(tester, markdownExample);
      expect(find.text('完成报告'), findsOneWidget);
      expect(find.text('第一项'), findsOneWidget);
      expect(find.byType(Table), findsOneWidget);
      expect(find.byIcon(Icons.check_box_outlined), findsOneWidget);
      expect(find.textContaining('inline()'), findsWidgets);
      expect(find.text('final value = 42;'), findsOneWidget);
      expect(find.text('架构示意'), findsOneWidget);
      expect(find.byType(Image), findsNothing);
      expect(find.textContaining('```'), findsNothing);
    },
  );
  testWidgets('links use XwLink and open a validated external web URL', (
    tester,
  ) async {
    Uri? opened;
    await pumpMarkdown(
      tester,
      '[打开](https://example.test/path)',
      open: (uri) async {
        opened = uri;
        return true;
      },
    );
    expect(find.byType(XwLink), findsOneWidget);
    await tester.tap(find.text('打开'));
    await tester.pumpAndSettle();
    expect(opened, Uri.parse('https://example.test/path'));
    opened = null;
    await pumpMarkdown(
      tester,
      '[文件](file:///private/secret)',
      open: (uri) async {
        opened = uri;
        return true;
      },
    );
    await tester.tap(find.text('文件'));
    await tester.pumpAndSettle();
    expect(opened, isNull);
  });
  testWidgets(
    'code scrolls horizontally and long press copies the entire block',
    (tester) async {
      String? copied;
      tester.binding.defaultBinaryMessenger.setMockMethodCallHandler(
        SystemChannels.platform,
        (call) async {
          if (call.method == 'Clipboard.setData') {
            copied = (call.arguments as Map)['text'] as String;
          }
          return null;
        },
      );
      addTearDown(
        () => tester.binding.defaultBinaryMessenger.setMockMethodCallHandler(
          SystemChannels.platform,
          null,
        ),
      );
      final code = 'final value = "${'long'.padRight(200, 'x')}";';
      await pumpMarkdown(tester, '```dart\n$code\n```');
      final horizontal = find.byWidgetPredicate(
        (widget) =>
            widget is SingleChildScrollView &&
            widget.scrollDirection == Axis.horizontal,
      );
      expect(horizontal, findsWidgets);
      await tester.longPress(
        find.byWidgetPredicate(
          (widget) =>
              widget is Semantics && widget.properties.label == '长按复制代码',
        ),
      );
      await tester.pumpAndSettle();
      expect(copied, code);
      expect(find.text('代码已复制'), findsOneWidget);
    },
  );
  testWidgets('long replies are initially bounded and expand only on request', (
    tester,
  ) async {
    final text = '${'第一段。\n\n' * 1000}最后一段';
    await pumpMarkdown(tester, text);
    expect(find.text('最后一段'), findsNothing);
    expect(find.text('展开全文'), findsOneWidget);
    await tester.ensureVisible(find.text('展开全文'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('展开全文'));
    await tester.pumpAndSettle();
    expect(find.text('最后一段'), findsOneWidget);
  });
}
