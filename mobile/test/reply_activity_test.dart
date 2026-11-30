import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:xuanwu_mobile/contract/app_contract.dart';
import 'package:xuanwu_mobile/design/theme.dart';
import 'package:xuanwu_mobile/design/tokens.g.dart';
import 'package:xuanwu_mobile/features/thread/reply_activity.dart';

const _tools = [
  ToolActivity(id: 'a', name: 'issue_query', label: '1179', state: ToolState.done),
  ToolActivity(id: 'b', name: 'host_shell', label: 'git status', state: ToolState.error),
];

Widget _host(Widget child) => MaterialApp(
      theme: ThemeData(extensions: const [XwTheme(XwPalette.night)]),
      home: Scaffold(body: child),
    );

void main() {
  test('summary mirrors the web wording', () {
    expect(replyActivitySummary(const [], running: true), '正在想…');
    expect(replyActivitySummary(const [ToolActivity(id: 'x', name: 'dispatch_start', label: '部署', state: ToolState.running)], running: true),
        '正在调用 dispatch_start · 部署');
    expect(replyActivitySummary(_tools, running: false), '用了 2 个工具 · 1 个出错');
  });

  testWidgets('tools are folded until tapped; nothing shows for a finished reply without tools', (tester) async {
    await tester.pumpWidget(_host(const ReplyActivity(tools: _tools, running: false)));
    expect(find.text('用了 2 个工具 · 1 个出错'), findsOneWidget);
    expect(find.text('issue_query'), findsNothing);
    await tester.tap(find.text('用了 2 个工具 · 1 个出错'));
    await tester.pump();
    expect(find.text('issue_query'), findsOneWidget);
    expect(find.text('git status'), findsOneWidget);

    await tester.pumpWidget(_host(const ReplyActivity(tools: [], running: false)));
    expect(find.byType(InkWell), findsNothing);
    expect(find.textContaining('工具'), findsNothing);
  });
}
