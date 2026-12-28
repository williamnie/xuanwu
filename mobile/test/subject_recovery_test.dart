import 'dart:async';
import 'dart:convert';

import 'package:flutter/widgets.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:xuanwu_mobile/contract/app_contract.dart';
import 'package:xuanwu_mobile/contract/owner_todos.dart';
import 'package:xuanwu_mobile/data/feed_repository.dart';
import 'package:xuanwu_mobile/data/hub_client.dart';
import 'package:xuanwu_mobile/data/owner_todo_repository.dart';
import 'package:xuanwu_mobile/data/subject_repository.dart';
import 'package:xuanwu_mobile/data/thread_decision_guard.dart';
import 'package:xuanwu_mobile/features/thread/thread_screen.dart';
import 'package:xuanwu_mobile/state/voice_state.dart';
import 'package:xuanwu_mobile/features/session/subject_review_sheet.dart';
import 'package:xuanwu_mobile/features/thread/owner_todo_sheet.dart';
import 'package:xuanwu_mobile/state/owner_todo_state.dart';
import 'package:xuanwu_mobile/state/subject_review_state.dart';

import 'contract_fixtures_test.dart' show fixture;
import 'fixtures/thread_screen_harness.dart';

class _Hub {
  final requests = <Json>[];
  final guard = ThreadDecisionGuard.forReviews(DemoFeedRepository());
  final flow = fixture('subject_review_flow.json')! as Json;
  late final key = (flow['commits'] as Json)['subjectKey']! as String;
  String closeResult = 'rejected';

  late final client = HubClient(
    HubConnection(baseUrl: Uri.parse('https://hub.test'), token: 'fixture'),
    client: MockClient((request) async {
      http.Response json(Json data) =>
          http.Response.bytes(utf8.encode(jsonEncode(data)), 200);
      if (request.method == 'GET') {
        if (request.url.path == '/api/app/subjects') {
          return json(flow['commits']! as Json);
        }
        expect(request.url.queryParameters['requestId'], 'lost-request-1');
        return http.Response('{}', 404);
      }
      final body = jsonDecode(utf8.decode(request.bodyBytes)) as Json;
      requests.add(body);
      if (body['op'] == 'closeUnreceived' && closeResult == 'unsupported') {
        return http.Response('{}', 400);
      }
      final state = body['op'] == 'closeUnreceived' ? closeResult : 'applied';
      return json({
        'requestId': body['requestId'],
        'subjectKey': body['subjectKey'],
        'state': state,
        if (state == 'applied')
          'result': {'todoId': 12, 'rev': 1, 'actionRef': 'A3'},
      });
    }),
  );

  Future<void> open(
    WidgetTester tester, {
    required bool session,
    Brightness brightness = Brightness.light,
  }) async {
    addTearDown(client.close);
    await guard.reserve(
      session ? key : 'owner-todo:todo:new',
      'lost-request-1',
    );
    final repo = HubSubjectRepository(client);
    await pumpThread(
      tester,
      DemoFeedRepository(
        page: const FeedPage(items: [], status: AppStatus.empty),
      ),
      brightness: brightness,
      overrides: [
        voiceControllerProvider.overrideWith(SilentVoice.new),
        subjectRepositoryProvider.overrideWithValue(repo),
        subjectReviewProvider.overrideWithValue(
          SubjectReviewActions(repo, guard, () => true),
        ),
        ownerTodoListProvider('today').overrideWith(
          (_) async => const OwnerTodoList(
            today: '2027-03-08',
            zone: 'Asia/Shanghai',
            todos: [],
          ),
        ),
        ownerTodoActionsProvider.overrideWithValue(
          OwnerTodoActions(OwnerTodoRepository(client), guard),
        ),
      ],
    );
    final context = tester.element(find.byType(ThreadScreen));
    unawaited(
      session ? showSubjectReview(context, key) : showOwnerTodos(context),
    );
    await tester.pumpAndSettle();
    if (!session) {
      await tester.enterText(
        find.descendant(
          of: find.byType(OwnerTodoSheet),
          matching: find.byType(EditableText),
        ),
        '待办没有送到',
      );
      await tester.tap(find.text('记下'));
      await tester.pumpAndSettle();
    }
    expect(find.text('撤回未收到的请求'), findsNothing);
    await tester.tap(find.text('查这次请求'));
    await tester.pumpAndSettle();
    expect(await guard.restore(), isNotEmpty);
    expect(requests, isEmpty);
    expect(find.text('撤回未收到的请求'), findsOneWidget);
  }
}

Future<void> openMissingRequest(WidgetTester tester, Brightness brightness) =>
    _Hub().open(tester, session: true, brightness: brightness);

void main() {
  test('请求已发出但收不到回执，查询 404 保留占位，撤回后重试复用正确的业务键', () async {
    String? first;
    final sent = <Json>[];
    final client = HubClient(
      HubConnection(
        baseUrl: Uri.parse('https://fixture.test'),
        token: 'fixture',
      ),
      client: MockClient((request) async {
        if (request.method == 'GET') return http.Response('{}', 404);
        final body = jsonDecode(utf8.decode(request.bodyBytes)) as Json;
        sent.add(body);
        if (first == null) {
          first = body['requestId'] as String;
          throw TimeoutException('未送达');
        }
        return http.Response(
          jsonEncode({
            'requestId': body['requestId'],
            'subjectKey': body['subjectKey'],
            'state': body['op'] == 'closeUnreceived' ? 'rejected' : 'applied',
          }),
          200,
        );
      }),
    );
    addTearDown(client.close);
    final guard = ThreadDecisionGuard.forReviews(DemoFeedRepository());
    final actions = OwnerTodoActions(OwnerTodoRepository(client), guard);
    const key = 'todo:7:question';
    await expectLater(
      actions.snooze(key, 'v1', 123),
      throwsA(isA<TimeoutException>()),
    );
    await expectLater(
      actions.lookup(key),
      throwsA(isA<MissingSubjectReceipt>()),
    );
    expect(await actions.pending(key), first);
    expect(await actions.lookup(key, closeId: first), isFalse);
    expect(await actions.snooze(key, 'v1', 456), isTrue);
    expect(sent[1]['requestId'], first);
    expect(sent.last['requestId'], isNot(first));
    expect(await guard.restore(), isEmpty);
  });

  test('断网时不占用新建待办；已有请求只按匹配的原编号撤回', () async {
    final hub = _Hub();
    addTearDown(hub.client.close);
    final actions = OwnerTodoActions(
      OwnerTodoRepository(hub.client),
      hub.guard,
      online: () => false,
    );
    await expectLater(
      actions.change('todo:new', '0', {'op': 'create', 'title': '私密待办'}),
      throwsA(isA<HubRequestFailed>()),
    );
    expect(await hub.guard.restore(), isEmpty);
    await hub.guard.reserve('owner-todo:todo:new', 'next-request');
    expect(await actions.lookup('todo:new', closeId: 'old-request'), isNull);
    expect(await actions.pending('todo:new'), 'next-request');
    expect(hub.requests, isEmpty);
  });

  for (final session in [false, true]) {
    testWidgets('${session ? '会话' : '待办'}：断线重开查不到时不换编号，撤回成功才能再次操作', (
      tester,
    ) async {
      final hub = _Hub();
      await hub.open(tester, session: session);
      await tester.tap(find.text('撤回未收到的请求'));
      await tester.pumpAndSettle();
      expect(hub.requests.single, {
        'op': 'closeUnreceived',
        'subjectKey': session ? hub.key : 'todo:new',
        'requestId': 'lost-request-1',
      });
      expect(await hub.guard.restore(), isEmpty);
      expect(find.text('查这次请求'), findsNothing);
      if (session) {
        await tester.tap(find.text('接手修改'));
        await tester.pumpAndSettle();
        await tester.enterText(
          find.descendant(
            of: find.byType(SubjectReviewSheet),
            matching: find.byType(EditableText),
          ),
          '补好说明',
        );
        await tester.tap(find.text('登记接手'));
      } else {
        expect(find.text('待办没有送到'), findsOneWidget);
        await tester.tap(find.text('记下'));
      }
      await tester.pumpAndSettle();
      expect(hub.requests, hasLength(2));
      expect(hub.requests.last['requestId'], isNot('lost-request-1'));
      expect(hub.requests.last['op'], session ? 'takeover' : 'todo');
      expect(await hub.guard.restore(), isEmpty);
    });
  }

  testWidgets('撤回时原请求已受理，展示原结果且不再发任务', (tester) async {
    final hub = _Hub()..closeResult = 'applied';
    await hub.open(tester, session: true);
    await tester.tap(find.text('撤回未收到的请求'));
    await tester.pumpAndSettle();
    expect(find.textContaining('等待你确认'), findsOneWidget);
    expect(find.text('开始评审'), findsNothing);
    expect(await hub.guard.restore(), isEmpty);
    expect(hub.requests, hasLength(1));
  });

  testWidgets('上次新建已受理时不会丢掉重开后填写的另一条待办', (tester) async {
    final hub = _Hub()..closeResult = 'applied';
    await hub.open(tester, session: false);
    await tester.tap(find.text('撤回未收到的请求'));
    await tester.pumpAndSettle();
    expect(find.text('待办没有送到'), findsOneWidget);
    expect(await hub.guard.restore(), isEmpty);
    expect(hub.requests, hasLength(1));
  });

  testWidgets('旧中枢拒绝撤回操作时仍保留原编号', (tester) async {
    final hub = _Hub()..closeResult = 'unsupported';
    await hub.open(tester, session: true);
    await tester.tap(find.text('撤回未收到的请求'));
    await tester.pumpAndSettle();
    expect((await hub.guard.restore())[hub.key], 'lost-request-1');
    expect(find.text('查这次请求'), findsOneWidget);
  });
}
