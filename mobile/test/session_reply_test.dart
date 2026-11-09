import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:xuanwu_mobile/contract/agent_session_contract.dart';
import 'package:xuanwu_mobile/app/providers.dart';
import 'package:xuanwu_mobile/contract/app_contract.dart';
import 'package:xuanwu_mobile/data/agent_session_repository.dart';
import 'package:xuanwu_mobile/data/hub_client.dart';
import 'package:xuanwu_mobile/design/theme.dart';
import 'package:xuanwu_mobile/features/session/agent_session_page.dart';
import 'package:xuanwu_mobile/features/voice/voice_composer.dart';
import 'package:xuanwu_mobile/state/agent_session_state.dart';
import 'package:xuanwu_mobile/state/session_reply_state.dart';
import 'package:xuanwu_mobile/state/voice_state.dart';

import 'voice_state_test.dart' show FakeVoice;

Json fixture() =>
    jsonDecode(File('contract/fixtures/agent_session.json').readAsStringSync())
        as Json;
AgentSession emptySession({bool available = true}) => AgentSession.fromJson({
  ...fixture(),
  'id': 'codex:reply-test',
  'agent': 'codex',
  'turns': [],
  'messages': [],
  'resume_command': 'codex resume reply-test',
  'continuation': {
    'can_reply': available,
    if (available) 'delivery': 'resume',
    if (!available) 'reason': '会话所在机器离线，请上线后再发',
  },
});

class ReplyRepo implements AgentSessionRepository {
  ReplyRepo(this.session);
  AgentSession session;
  final updates = StreamController<AgentSession>.broadcast();
  final sent = <({String id, String text, String clientId})>[];
  Completer<SessionMessage> response = Completer();
  @override
  Stream<AgentSession> watch(String id) async* {
    yield session;
    yield* updates.stream;
  }

  @override
  Future<SessionMessage> send(
    String id, {
    required String text,
    required String clientMessageId,
  }) {
    sent.add((id: id, text: text, clientId: clientMessageId));
    return response.future;
  }

  SessionMessage receipt(String status, {String? reason}) => SessionMessage(
    messageId: 'server-message-1',
    clientMessageId: sent.last.clientId,
    status: status,
    reason: reason,
    createdAt: '2026-11-07T00:00:00Z',
    updatedAt: '2026-11-07T00:00:00Z',
    turnSeq: status == 'completed' ? 1 : null,
  );
  void completeFromServer({String status = 'completed', String? reason}) {
    final message = receipt(status, reason: reason);
    session = AgentSession.fromJson({
      ...session.toJson(),
      'continuation': {
        'can_reply': status == 'completed' || status == 'failed',
        'delivery': 'resume',
      },
      'messages': [message.toJson()],
      'turns': status == 'completed'
          ? [
              {
                'seq': 1,
                'at': message.updatedAt,
                'message_id': message.messageId,
                'user': sent.last.text,
                'assistant': '## 测试已过\n\n全部通过。',
              },
            ]
          : [],
    });
    updates.add(session);
  }
}

Future<ProviderContainer> pumpReply(
  WidgetTester tester,
  ReplyRepo repo, {
  FakeVoice? voice,
  bool backgroundComposer = false,
  Size size = const Size(390, 844),
  double scale = 1,
  double keyboardInset = 0,
}) async {
  tester.view
    ..physicalSize = size
    ..devicePixelRatio = 1;
  tester.view.viewInsets = FakeViewPadding(bottom: keyboardInset);
  addTearDown(tester.view.reset);
  var serial = 0;
  final container = ProviderContainer(
    overrides: [
      agentSessionRepositoryProvider.overrideWithValue(repo),
      sessionMessageIdProvider.overrideWithValue(
        () => 'app-client-${++serial}',
      ),
      if (voice != null) voiceInputProvider.overrideWithValue(voice),
    ],
  );
  addTearDown(container.dispose);
  addTearDown(repo.updates.close);
  await tester.pumpWidget(
    UncontrolledProviderScope(
      container: container,
      child: MaterialApp(
        theme: buildXwTheme(Brightness.dark),
        builder: (context, child) => MediaQuery(
          data: MediaQuery.of(
            context,
          ).copyWith(textScaler: TextScaler.linear(scale)),
          child: child!,
        ),
        home: Stack(
          children: [
            if (backgroundComposer)
              Offstage(
                child: Scaffold(
                  body: VoiceComposer(hint: '对玄武说', onSubmit: (_) {}),
                ),
              ),
            AgentSessionPage(sessionId: repo.session.id),
          ],
        ),
      ),
    ),
  );
  await tester.pumpAndSettle();
  return container;
}

class _Connection extends HubConnectionNotifier {
  @override
  HubConnection? build() =>
      HubConnection(baseUrl: Uri.parse('http://hub.local'), token: 'private');
  void drop() => state = null;
}

void main() {
  testWidgets(
    'keyboard and large text keep the narrow composer reachable without overflow',
    (tester) async {
      final repo = ReplyRepo(emptySession());
      await pumpReply(
        tester,
        repo,
        size: const Size(320, 640),
        scale: 1.8,
        keyboardInset: 260,
      );
      await tester.ensureVisible(find.byType(TextField));
      await tester.pumpAndSettle();
      await tester.enterText(find.byType(TextField), '小屏也能说');
      await tester.pumpAndSettle();
      expect(tester.takeException(), isNull);
      expect(
        tester.widget<TextField>(find.byType(TextField)).controller!.text,
        '小屏也能说',
      );
    },
  );
  testWidgets(
    'server failure displays its cause and re-edit creates a new deliberate message',
    (tester) async {
      final repo = ReplyRepo(emptySession());
      await pumpReply(tester, repo);
      await tester.enterText(find.byType(TextField), '修一下');
      await tester.pump();
      await tester.tap(find.byTooltip('发送'));
      await tester.pump();
      repo.response.complete(repo.receipt('sending'));
      await tester.pumpAndSettle();
      repo.completeFromServer(status: 'failed', reason: '会话归属已变化，请重新打开会话');
      await tester.pumpAndSettle();
      expect(find.text('续聊失败'), findsOneWidget);
      expect(find.text('会话归属已变化，请重新打开会话'), findsOneWidget);
      final original = repo.sent.single.clientId;
      await tester.tap(find.text('重新编辑'));
      await tester.pump();
      repo.response = Completer();
      await tester.tap(find.byTooltip('发送'));
      await tester.pump();
      expect(repo.sent.last.clientId, isNot(original));
      repo.response.complete(repo.receipt('running'));
      await tester.pumpAndSettle();
    },
  );
  test('draft contents clear when the paired connection changes', () {
    final container = ProviderContainer(
      overrides: [hubConnectionProvider.overrideWith(_Connection.new)],
    );
    addTearDown(container.dispose);
    container
        .read(sessionReplyProvider('codex:private').notifier)
        .draft('private draft');
    expect(
      container.read(sessionReplyProvider('codex:private')).draft,
      'private draft',
    );
    (container.read(hubConnectionProvider.notifier) as _Connection).drop();
    expect(
      container.read(sessionReplyProvider('codex:private')).draft,
      isEmpty,
    );
  });

  testWidgets(
    'optimistic sending/queued status becomes one native turn with Markdown reply',
    (tester) async {
      final repo = ReplyRepo(emptySession());
      await pumpReply(tester, repo);
      await tester.enterText(find.byType(TextField), '补个测试');
      await tester.pump();
      await tester.tap(find.byTooltip('发送'));
      await tester.pump();
      expect(find.text('发送中'), findsOneWidget);
      expect(repo.sent.single.text, '补个测试');
      repo.response.complete(
        repo.receipt('sending', reason: '电脑上正在运行，结束后自动发送'),
      );
      await tester.pumpAndSettle();
      expect(find.text('等电脑空闲'), findsOneWidget);
      expect(
        tester.widget<TextField>(find.byType(TextField)).controller!.text,
        isEmpty,
      );
      expect(tester.widget<TextField>(find.byType(TextField)).enabled, isFalse);
      repo.completeFromServer();
      await tester.pumpAndSettle();
      expect(find.text('补个测试'), findsOneWidget);
      expect(find.text('测试已过'), findsOneWidget);
      expect(find.text('完成'), findsOneWidget);
      expect(find.byKey(const ValueKey('local-app-client-1')), findsNothing);
      expect(tester.widget<TextField>(find.byType(TextField)).enabled, isTrue);
    },
  );

  testWidgets(
    'network retry reuses client id and keeps draft without duplicating optimistic message',
    (tester) async {
      final repo = ReplyRepo(emptySession());
      await pumpReply(tester, repo);
      await tester.enterText(find.byType(TextField), '继续做');
      await tester.pump();
      await tester.tap(find.byTooltip('发送'));
      await tester.pump();
      repo.response.completeError(const HubRequestFailed(503, '连接中断'));
      await tester.pumpAndSettle();
      final original = repo.sent.single.clientId;
      expect(find.text('送达待确认'), findsOneWidget);
      expect(
        tester.widget<TextField>(find.byType(TextField)).controller!.text,
        '继续做',
      );
      repo.response = Completer();
      await tester.tap(find.text('重试发送'));
      await tester.pump();
      expect(repo.sent.last.clientId, original);
      expect(repo.sent, hasLength(2));
      repo.response.complete(repo.receipt('running'));
      await tester.pumpAndSettle();
      expect(find.text('运行中'), findsOneWidget);
      expect(find.text('继续做'), findsOneWidget);
    },
  );

  testWidgets(
    'poll acknowledgment wins over a lost HTTP response and clears the matching draft',
    (tester) async {
      final repo = ReplyRepo(emptySession());
      await pumpReply(tester, repo);
      await tester.enterText(find.byType(TextField), '只发一次');
      await tester.pump();
      await tester.tap(find.byTooltip('发送'));
      await tester.pump();
      repo.completeFromServer();
      await tester.pumpAndSettle();
      repo.response.completeError(const HubRequestFailed(503, '连接中断'));
      await tester.pumpAndSettle();
      expect(find.text('只发一次'), findsOneWidget);
      expect(find.text('重试发送'), findsNothing);
      expect(
        tester.widget<TextField>(find.byType(TextField)).controller!.text,
        isEmpty,
      );
      expect(repo.sent, hasLength(1));
    },
  );

  testWidgets('lost POST times out and retry preserves the client message id', (
    tester,
  ) async {
    final repo = ReplyRepo(emptySession());
    await pumpReply(tester, repo);
    await tester.enterText(find.byType(TextField), '不要重复投递');
    await tester.pump();
    await tester.tap(find.byTooltip('发送'));
    await tester.pump();
    final original = repo.sent.single.clientId;
    await tester.pump(const Duration(seconds: 31));
    await tester.pumpAndSettle();
    expect(find.text('玄武未在 30 秒内确认。请点「重试发送」，会沿用原消息编号。'), findsOneWidget);
    repo.response = Completer();
    await tester.tap(find.text('重试发送'));
    await tester.pump();
    expect(repo.sent.last.clientId, original);
    repo.response.complete(repo.receipt('running'));
    await tester.pumpAndSettle();
    expect(find.text('运行中'), findsOneWidget);
  });

  testWidgets(
    'poll receipt survives a late POST failure before a native turn appears',
    (tester) async {
      final repo = ReplyRepo(emptySession());
      await pumpReply(tester, repo);
      await tester.enterText(find.byType(TextField), '等待授权');
      await tester.pump();
      await tester.tap(find.byTooltip('发送'));
      await tester.pump();
      repo.completeFromServer(status: 'waiting_approval', reason: '请在电脑确认');
      await tester.pumpAndSettle();
      repo.response.completeError(const HubRequestFailed(503, '连接中断'));
      await tester.pumpAndSettle();
      expect(find.text('待电脑授权'), findsOneWidget);
      expect(find.text('重试发送'), findsNothing);
      expect(find.text('续聊失败'), findsNothing);
    },
  );

  testWidgets(
    'draft survives leaving the page, and unavailable machine keeps draft and copy command',
    (tester) async {
      final repo = ReplyRepo(emptySession(available: false));
      final container = await pumpReply(tester, repo);
      container
          .read(sessionReplyProvider(repo.session.id).notifier)
          .draft('保留这句话');
      await tester.pump();
      expect(tester.widget<TextField>(find.byType(TextField)).enabled, isFalse);
      expect(find.text('会话所在机器离线，请上线后再发'), findsOneWidget);
      expect(find.byTooltip('复制继续命令'), findsOneWidget);
      await tester.pumpWidget(
        UncontrolledProviderScope(
          container: container,
          child: MaterialApp(
            theme: buildXwTheme(Brightness.dark),
            home: const Scaffold(),
          ),
        ),
      );
      await tester.pumpAndSettle();
      await tester.pumpWidget(
        UncontrolledProviderScope(
          container: container,
          child: MaterialApp(
            theme: buildXwTheme(Brightness.dark),
            home: AgentSessionPage(sessionId: repo.session.id),
          ),
        ),
      );
      await tester.pumpAndSettle();
      expect(
        tester.widget<TextField>(find.byType(TextField)).controller!.text,
        '保留这句话',
      );
      expect(repo.sent, isEmpty);
    },
  );

  testWidgets(
    'voice uses run color and one overlay when another composer remains mounted',
    (tester) async {
      final repo = ReplyRepo(emptySession()), voice = FakeVoice();
      await pumpReply(tester, repo, voice: voice, backgroundComposer: true);
      final gesture = await tester.startGesture(
        tester.getCenter(find.byTooltip('按住说话')),
      );
      await tester.pump(const Duration(milliseconds: 600));
      await tester.pump();
      expect(find.byType(VoiceOverlay), findsOneWidget);
      expect(
        tester.widget<VoiceOverlay>(find.byType(VoiceOverlay)).run,
        isTrue,
      );
      await gesture.up();
      await tester.pump();
      expect(repo.sent.single.text, '最后的完整一句');
      repo.response.complete(repo.receipt('running'));
      await tester.pumpAndSettle();
      expect(find.byType(VoiceOverlay), findsNothing);
    },
  );

  testWidgets(
    'reopening with just server receipts shows unattached failures in chronological order',
    (tester) async {
      final session = AgentSession.fromJson({
        ...emptySession().toJson(),
        'turns': [
          {
            'seq': 1,
            'at': '2026-11-07T10:01:00Z',
            'user': '后来的对话',
            'assistant': '处理完了',
          },
        ],
        'messages': [
          {
            'message_id': 'old-missing-turn',
            'client_message_id': 'client-1',
            'status': 'failed',
            'reason': '续聊未确认送达，请查看电脑会话；不会自动重发',
            'created_at': '2026-11-07T10:00:00Z',
            'updated_at': '2026-11-07T10:00:02Z',
          },
        ],
      });
      final repo = ReplyRepo(session);
      await pumpReply(tester, repo, size: const Size(320, 640));
      final card = find.byKey(const ValueKey('receipt-old-missing-turn'));
      expect(card, findsOneWidget);
      expect(find.text('送达待确认'), findsOneWidget);
      expect(find.textContaining('确认没有这条消息后再发送'), findsOneWidget);
      expect(
        tester.getTopLeft(card).dy,
        lessThan(tester.getTopLeft(find.text('后来的对话')).dy),
      );
      expect(find.text('重试发送'), findsNothing);
      expect(find.text('重新编辑'), findsNothing);
      expect(repo.sent, isEmpty);
      expect(tester.takeException(), isNull);
    },
  );

  test(
    'first load exposes the connection failure and recovers on the next poll',
    () async {
      var calls = 0;
      final client = HubClient(
        HubConnection(baseUrl: Uri.parse('http://hub.local'), token: 'paired'),
        client: MockClient(
          (_) async => ++calls == 1
              ? http.Response('', 503)
              : http.Response.bytes(utf8.encode(jsonEncode(fixture())), 200),
        ),
      );
      addTearDown(client.close);
      await expectLater(
        HubAgentSessionRepository(
          client,
          interval: Duration.zero,
        ).watch('demo'),
        emitsInOrder([
          emitsError(isA<HubRequestFailed>()),
          isA<AgentSession>(),
        ]),
      );
    },
  );

  test(
    'continuation keeps the business reason when the hub rejects admission',
    () async {
      final client = HubClient(
        HubConnection(baseUrl: Uri.parse('http://hub.local'), token: 'paired'),
        client: MockClient(
          (_) async => http.Response.bytes(
            utf8.encode(jsonEncode({'message': '会话所在机器离线，请上线后再发'})),
            409,
          ),
        ),
      );
      addTearDown(client.close);
      await expectLater(
        HubAgentSessionRepository(
          client,
        ).send('codex:test', text: '继续', clientMessageId: 'app-test-1'),
        throwsA(
          isA<HubRequestFailed>().having(
            (e) => e.message,
            'reason',
            '会话所在机器离线，请上线后再发',
          ),
        ),
      );
    },
  );

  test(
    'repository posts only text and client id to the encoded session endpoint',
    () async {
      final client = HubClient(
        HubConnection(baseUrl: Uri.parse('http://hub.local'), token: 'paired'),
        client: MockClient((request) async {
          expect(
            request.url.pathSegments.sublist(
              request.url.pathSegments.length - 2,
            ),
            ['codex:test', 'messages'],
          );
          expect(jsonDecode(request.body), {
            'text': '你好',
            'client_message_id': 'app-client-1',
          });
          expect(request.headers['authorization'], 'Bearer paired');
          return http.Response(
            jsonEncode({
              'message_id': 'server',
              'client_message_id': 'app-client-1',
              'status': 'sending',
              'created_at': '2026-11-07T00:00:00Z',
              'updated_at': '2026-11-07T00:00:00Z',
            }),
            200,
          );
        }),
      );
      addTearDown(client.close);
      expect(
        (await HubAgentSessionRepository(client).send(
          'codex:test',
          text: '你好',
          clientMessageId: 'app-client-1',
        )).status,
        'sending',
      );
    },
  );
}
