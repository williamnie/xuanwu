import 'package:flutter/material.dart';
import 'package:flutter_markdown_plus/flutter_markdown_plus.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:xuanwu_mobile/contract/app_contract.dart';
import 'package:xuanwu_mobile/design/theme.dart';
import 'package:xuanwu_mobile/features/feed/card_view.dart';

import 'dart:convert';
import 'dart:io';

void main() {
  testWidgets('plan facts render compact headings and fold long Markdown', (
    tester,
  ) async {
    final json =
        (jsonDecode(
                      File('contract/fixtures/feed_page.json')
                          .readAsStringSync(),
                    )['items']
                    as List)
                .firstWhere((e) => e['type'] == 'card')['card']
            as Map<String, dynamic>;
    json['facts'] = [
      {'label': '做什么', 'value': '## 一句话目标\n\n- **确认**\n${'\n正文内容\n' * 20}'},
    ];
    await tester.pumpWidget(
      MaterialApp(
        theme: buildXwTheme(Brightness.dark),
        home: Scaffold(
          body: SingleChildScrollView(
            child: CardView(
              card: AppCard.fromJson(json),
              onDecision: (_, _, {choiceId}) {},
            ),
          ),
        ),
      ),
    );
    await tester.pumpAndSettle();
    expect(find.text('一句话目标'), findsOneWidget);
    expect(find.text('展开全文'), findsOneWidget);
    final md = tester.widget<MarkdownBody>(find.byType(MarkdownBody).last);
    expect(md.styleSheet!.h2!.fontSize, md.styleSheet!.p!.fontSize);
  });
}
