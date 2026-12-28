import 'dart:convert';

import 'package:flutter/widgets.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:xuanwu_mobile/contract/app_contract.dart';
import 'package:xuanwu_mobile/data/feed_repository.dart';
import 'package:xuanwu_mobile/data/hub_client.dart';
import 'package:xuanwu_mobile/features/issues/issue_board.dart';
import 'package:xuanwu_mobile/features/thread/thread_screen.dart';
import 'package:xuanwu_mobile/state/issue_state.dart';
import 'package:xuanwu_mobile/state/voice_state.dart';

import 'contract_fixtures_test.dart' show fixture;
import 'fixtures/thread_screen_harness.dart';

Future<List<http.Request>> openBoard(
  WidgetTester tester, {
  Brightness brightness = Brightness.light,
  bool missing = false,
  bool running = false,
  int? stopError,
  double width = 390,
  FeedPage? page,
}) async {
  final requests = <http.Request>[];
  final client = HubClient(
    HubConnection(baseUrl: Uri.parse('http://localhost'), token: 'test'),
    client: MockClient((request) async {
      requests.add(request);
      if (missing || (!running && requests.any((r) => r.method == 'POST'))) return http.Response('{}', 404);
      if (request.method == 'POST' && stopError != null) {
        return http.Response.bytes(utf8.encode('{"message":"未确认停下，远端没连着"}'), stopError);
      }
      if (request.method == 'POST') return http.Response('{"ok":true}', 200);
      final list = request.url.path == '/api/app/issues';
      final data = fixture(list ? 'issue_list.json' : 'issue_detail.json')! as Map<String, Object?>;
      if (running && !list) {
        data['issue'] = {...data['issue']! as Map<String, Object?>, 'running': true, 'status': 'doing'};
      }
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
  await pumpThread(
    tester,
    DemoFeedRepository(page: page),
    brightness: brightness,
    size: Size(width, 844),
    router: router,
    overrides: [voiceControllerProvider.overrideWith(SilentVoice.new), issueClientProvider.overrideWithValue(client)],
  );
  if (!missing && page == null) {
    await tester.tap(find.byTooltip('看板'));
    await tester.pumpAndSettle();
  }
  return requests;
}

void main() {
  for (final mixed in [true, false]) {
    testWidgets('等你里可以打开待处理看板，混合其他卡片 $mixed', (tester) async {
      final card = AppCard.fromJson(fixture('approval_card.json') as Json);
      final page = FeedPage(
        items: [if (mixed) CardItem(id: card.id, at: card.updatedAt, card: card)],
        status: AppStatus(waiting: mixed ? 2 : 1, running: 0, subjectsVersion: 'current'),
      );
      await openBoard(tester, page: page);
      await tester.tap(find.byKey(const ValueKey('header-pending-pill')));
      await tester.pumpAndSettle();
      if (mixed) {
        await tester.ensureVisible(find.text('看板 · 1'));
        await tester.tap(find.text('看板 · 1'));
        await tester.pumpAndSettle();
      }
      expect(find.byType(IssueBoard), findsOneWidget);
      expect(find.text('修复登录超时'), findsOneWidget);
    });
  }
  testWidgets('老玄武没有看板，首页收起入口', (tester) async {
    final requests = await openBoard(tester, missing: true);
    expect(requests.single.url.path, '/api/app/issues');
    expect(find.byTooltip('看板'), findsNothing);
  });

  for (final code in [409, 504]) {
    testWidgets('停机没收到确认（$code），留在详情明确提醒，不当成功', (tester) async {
      await openBoard(tester, running: true, stopError: code);
      await tester.tap(find.text('修复登录超时'));
      await tester.pumpAndSettle();
      await tester.tap(find.text('停下并取消'));
      await tester.pumpAndSettle();
      expect(find.textContaining('未确认停下'), findsOneWidget);
      expect(find.text('停下并取消'), findsOneWidget);
    });
  }

  for (final (label, target) in [('停下，退回待定', 'triage'), ('停下并取消', 'cancelled')]) {
    testWidgets('在做的任务可以$label，提交成功回列表刷新', (tester) async {
      final requests = await openBoard(tester, running: true);
      await tester.tap(find.text('修复登录超时'));
      await tester.pumpAndSettle();
      expect(find.text('开始排队'), findsNothing);
      await tester.tap(find.text(label));
      await tester.pumpAndSettle();
      final sent = requests.singleWhere((r) => r.method == 'POST');
      expect((jsonDecode(sent.body) as Map<String, Object?>)['to'], target);
      expect(requests.last.url.path, '/api/app/issues');
      expect(find.byType(IssueBoard), findsOneWidget);
    });
  }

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
    await tester.pageBack();
    await tester.pumpAndSettle();
    expect(find.text('这台电脑没有开启看板'), findsOneWidget);
    await tester.pageBack();
    await tester.pumpAndSettle();
    expect(find.byType(ThreadScreen), findsOneWidget);
    expect(find.byTooltip('看板'), findsNothing);
  });
}
