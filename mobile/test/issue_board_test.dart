import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:xuanwu_mobile/app/providers.dart';
import 'package:xuanwu_mobile/data/feed_repository.dart';
import 'package:xuanwu_mobile/data/hub_client.dart';
import 'package:xuanwu_mobile/design/theme.dart';
import 'package:xuanwu_mobile/features/issues/issue_board.dart';
import 'package:xuanwu_mobile/features/thread/thread_screen.dart';
import 'package:xuanwu_mobile/state/issue_state.dart';

import 'contract_fixtures_test.dart' show fixture;

Future<List<http.Request>> openBoard(
  WidgetTester tester, {
  Brightness brightness = Brightness.light,
  bool missing = false,
  double width = 390,
}) async {
  tester.view
    ..devicePixelRatio = 1
    ..physicalSize = Size(width, 844);
  addTearDown(tester.view.reset);
  final requests = <http.Request>[];
  final client = HubClient(
    HubConnection(baseUrl: Uri.parse('http://localhost'), token: 'test'),
    client: MockClient((request) async {
      requests.add(request);
      if (missing || requests.any((r) => r.method == 'POST')) return http.Response('{}', 404);
      final data = fixture(request.url.path == '/api/app/issues' ? 'issue_list.json' : 'issue_detail.json');
      return http.Response.bytes(utf8.encode(jsonEncode(data)), 200);
    }),
  );
  addTearDown(client.close);
  final router = GoRouter(
    routes: [
      GoRoute(path: '/', builder: (_, _) => const ThreadScreen()),
      GoRoute(path: '/issues', builder: (_, _) => const IssueBoard()),
    ],
  );
  addTearDown(router.dispose);
  await tester.pumpWidget(
    ProviderScope(
      overrides: [feedRepositoryProvider.overrideWithValue(DemoFeedRepository()), issueClientProvider.overrideWithValue(client)],
      child: MaterialApp.router(debugShowCheckedModeBanner: false, theme: buildXwTheme(brightness), routerConfig: router),
    ),
  );
  await tester.pumpAndSettle();
  if (!missing) {
    await tester.tap(find.byTooltip('看板'));
    await tester.pumpAndSettle();
  }
  return requests;
}

void main() {
  testWidgets('老玄武没有看板，首页收起入口', (tester) async {
    final requests = await openBoard(tester, missing: true);
    expect(requests.single.url.path, '/api/app/issues');
    expect(find.byTooltip('看板'), findsNothing);
  });

  testWidgets('五组、点开才读正文结果和提交，挪动只带当前版本，拔掉后收起入口', (tester) async {
    final requests = await openBoard(tester, width: 320);
    for (final label in ['等你', '在做', '排队', '待定', '做完']) {
      expect(find.textContaining(label), findsWidgets);
    }
    expect(requests.every((r) => r.url.path == '/api/app/issues'), isTrue);
    await tester.tap(find.text('修复登录超时'));
    await tester.pumpAndSettle();
    expect(requests.last.url.path, '/api/app/issues/7');
    expect(find.textContaining('验收标准'), findsWidgets);
    expect(find.textContaining('通过了 6 项测试'), findsWidgets);
    expect(find.textContaining('a17b923'), findsWidgets);
    await tester.tap(find.text('开始排队'));
    await tester.pumpAndSettle();
    final post = requests.singleWhere((r) => r.method == 'POST');
    expect(post.url.path, '/api/app/issues/7/move');
    expect(jsonDecode(post.body), fixture('issue_move.json'));
    while (find.byType(IssueBoard).evaluate().isNotEmpty) {
      await tester.pageBack();
      await tester.pumpAndSettle();
    }
    expect(find.byTooltip('看板'), findsNothing);
  });
}
