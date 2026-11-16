import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

import 'markdown_test.dart' show pumpMarkdown;

Iterable<TextSpan> spans(InlineSpan span) sync* {
  if (span is TextSpan) {
    yield span;
    for (final child in span.children ?? <InlineSpan>[]) {
      yield* spans(child);
    }
  }
}

void main() {
  for (final sample in {
    '**「开始」**后': '「开始」',
    '**“开始”**后': '“开始”',
    '点**‘确认’**后': '‘确认’',
    '点**确认**。': '确认',
    '（**重要**）': '重要',
    '**bold**': 'bold',
    '点__「确认」__后': '「确认」',
    '点__确认__后': '确认',
    '**「开始」**after': '「开始」',
    '点*「确认」*后': '「确认」',
    '点**（重要）：**后': '（重要）：',
  }.entries) {
    testWidgets('Chinese emphasis ${sample.key}', (tester) async {
      await pumpMarkdown(tester, sample.key);
      final rendered = tester
          .widgetList<RichText>(find.byType(RichText))
          .expand((w) => spans(w.text));
      expect(
        rendered.any(
          (s) =>
              s.text == sample.value &&
              (sample.key.contains('点*「')
                  ? s.style?.fontStyle == FontStyle.italic
                  : s.style?.fontWeight == FontWeight.w700),
        ),
        isTrue,
      );
    });
  }
  testWidgets('nested emphasis keeps inline code and entities', (tester) async {
    await pumpMarkdown(tester, '**「开始 `a**b**c` &amp; *强调*」**后');
    expect(find.textContaining('a**b**c'), findsWidgets);
    final rendered = tester
        .widgetList<RichText>(find.byType(RichText))
        .expand((w) => spans(w.text));
    expect(
      rendered.any(
        (s) =>
            s.text?.contains('「开始') == true &&
            s.style?.fontWeight == FontWeight.w700,
      ),
      isTrue,
    );
    expect(find.textContaining('&amp;'), findsNothing);
  });
  testWidgets('code escapes and link destinations keep literal delimiters', (
    tester,
  ) async {
    Uri? opened;
    await pumpMarkdown(
      tester,
      '`a**b**c`\n\n```\n**「开始」**后\n```\n\n'
      r'\*\*「开始」\*\*后'
      '\n\n[打开](https://example.test/a**「开始」**后)',
      open: (uri) async {
        opened = uri;
        return true;
      },
    );
    expect(find.textContaining('a**b**c'), findsWidgets);
    expect(find.text('**「开始」**后'), findsWidgets);
    await tester.tap(find.text('打开'));
    expect(opened, Uri.parse('https://example.test/a**「开始」**后'));
  });
}
