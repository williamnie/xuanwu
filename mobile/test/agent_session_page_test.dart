import 'dart:convert';
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';
import 'package:xuanwu_mobile/contract/agent_session_contract.dart';
import 'package:xuanwu_mobile/contract/app_contract.dart';
import 'package:xuanwu_mobile/data/agent_session_repository.dart';
import 'package:xuanwu_mobile/design/theme.dart';
import 'package:xuanwu_mobile/features/feed/card_view.dart';
import 'package:xuanwu_mobile/features/session/agent_session_page.dart';
import 'package:xuanwu_mobile/features/session/agent_sessions_page.dart';
import 'package:xuanwu_mobile/state/agent_session_state.dart';

Json _fixture(String name) =>
    jsonDecode(File('contract/fixtures/$name').readAsStringSync()) as Json;

class _Repo implements AgentSessionRepository {
  final requested = <String>[];
  AgentSession session = AgentSession.fromJson(_fixture('agent_session.json'));
  List<AgentSessionSummary> recent = [];
  @override
  Future<List<AgentSessionSummary>> listRecent() async => recent;
  @override
  Future<SessionMessage> send(String id, {required String text, required String clientMessageId}) async => SessionMessage(messageId: 'message-$clientMessageId', clientMessageId: clientMessageId, status: 'running', createdAt: '2026-11-07T00:00:00Z', updatedAt: '2026-11-07T00:00:00Z');
  @override
  Stream<AgentSession> watch(String id) async* {
    requested.add(id);
    yield session;
  }
}

Future<(GoRouter, _Repo)> _pump(
  WidgetTester tester, {
  String initial = '/',
  String fixture = 'agent_session_card.json',
  AgentSession? session,
  CardDecisionCallback? onDecision,
  Size size = const Size(390, 844),
}) async {
  tester.view
    ..physicalSize = size
    ..devicePixelRatio = 1;
  addTearDown(tester.view.reset);
  final repo = _Repo();
  if (session != null) repo.session = session;
  final card = AppCard.fromJson(_fixture(fixture));
  final router = GoRouter(
    initialLocation: initial,
    routes: [
      GoRoute(
        path: '/',
        builder: (_, _) => Scaffold(
          body: ListView(
            children: [
              CardView(
                card: card,
                onDecision: onDecision ?? (_, _, {choiceId}) {},
              ),
            ],
          ),
        ),
      ),
      GoRoute(
        path: '/session/:id',
        builder: (_, state) =>
            AgentSessionPage(sessionId: state.pathParameters['id']!, focusReply: state.uri.queryParameters['reply'] == '1'),
      ),
    ],
  );
  addTearDown(router.dispose);
  await tester.pumpWidget(
    ProviderScope(
      overrides: [
        agentSessionRepositoryProvider.overrideWithValue(repo),
        sessionCardClockProvider.overrideWithValue(
          () => DateTime.utc(2026, 11, 6, 9, 14),
        ),
      ],
      child: MaterialApp.router(
        theme: buildXwTheme(Brightness.dark),
        routerConfig: router,
      ),
    ),
  );
  await tester.pumpAndSettle();
  return (router, repo);
}

void main() {
  testWidgets('同名会话从手机列表用稳定设备键打开', (tester) async {
    final now = DateTime.utc(2026, 11, 6, 9, 14).toIso8601String();
    final far = 'session:${List.filled(64, 'f').join()}';
    final near = 'session:${List.filled(64, 'a').join()}';
    final repo = _Repo()
      ..recent = [
        AgentSessionSummary(id: 'codex:same', subjectKey: far, title: '远端会话', agent: 'codex',
          project: '同名项目', branch: 'main', machine: '远端', open: true, asking: true, lastActiveAt: now),
        AgentSessionSummary(id: 'codex:same', subjectKey: near, title: '本机会话', agent: 'codex',
          project: '同名项目', branch: 'main', machine: '本机', open: true, asking: false, lastActiveAt: now),
      ];
    final router = GoRouter(routes: [
      GoRoute(path: '/', builder: (_, _) => const AgentSessionsPage()),
      GoRoute(path: '/session/:id', builder: (_, state) => Scaffold(body: Text(state.pathParameters['id']!))),
    ]);
    addTearDown(router.dispose);
    await tester.pumpWidget(ProviderScope(overrides: [agentSessionRepositoryProvider.overrideWithValue(repo)],
      child: MaterialApp.router(theme: buildXwTheme(Brightness.dark), routerConfig: router)));
    await tester.pumpAndSettle();
    await tester.tap(find.text('远端会话'));
    await tester.pumpAndSettle();
    expect(find.text(far), findsOneWidget);
  });

  testWidgets('question card reply enters session and focuses composer', (tester) async {
    await _pump(tester, fixture: 'agent_session_question_card.json');
    await tester.tap(find.text('回复')); await tester.pumpAndSettle();
    expect(tester.widget<TextField>(find.byType(TextField)).focusNode!.hasFocus, isTrue);
  });

  testWidgets('long session history only builds visible turns', (tester) async {
    final session = AgentSession.fromJson({
      ..._fixture('agent_session.json'),
      'turns': List.generate(
        200,
        (index) => {
          'seq': index,
          'at': '2026-11-06T00:00:00Z',
          'user': '第 $index 轮',
          'assistant': '这一轮已完成。\n\n' * 20,
        },
      ),
    });
    await _pump(tester, initial: '/session/lazy', session: session);
    expect(find.byKey(const ValueKey('session-turn-199')), findsOneWidget);
    expect(find.byKey(const ValueKey('session-turn-0')), findsNothing);
    expect(find.text('第 0 轮'), findsNothing);
    expect(tester.takeException(), isNull);
  });

  testWidgets(
    'session card shows the summary and opens the session',
    (tester) async {
      var decisions = 0;
      final (_, repo) = await _pump(
        tester,
        onDecision: (_, _, {choiceId}) => decisions++,
      );
      expect(find.text('修一下首页错位'), findsOneWidget);
      expect(find.text('先不看'), findsOneWidget);
      expect(find.text('2 分钟前'), findsOneWidget);
      await tester.tap(find.text('看会话'));
      await tester.pumpAndSettle();
      expect(
        repo.requested.single,
        'claude:5b1c2d3e-0000-4000-8000-000000000001',
      );
      expect(find.byType(AgentSessionPage), findsOneWidget);
      expect(decisions, 0);
    },
  );

  testWidgets('先不看 uses the existing seen decision without opening a session', (
    tester,
  ) async {
    CardAction? submitted;
    final (_, repo) = await _pump(
      tester,
      onDecision: (_, action, {choiceId}) => submitted = action,
    );
    await tester.tap(find.text('先不看'));
    await tester.pumpAndSettle();
    expect(submitted?.decision, Decision.approve);
    expect(repo.requested, isEmpty);
  });

  testWidgets(
    'question state shows its quoted summary and copies the resume command on a narrow screen',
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
      await _pump(
        tester,
        fixture: 'agent_session_question_card.json',
        size: const Size(320, 640),
      );
      expect(find.text('codex · 在问你'), findsOneWidget);
      expect(find.byKey(const ValueKey('session-question')), findsOneWidget);
      expect(find.text('刚刚'), findsOneWidget);
      await tester.ensureVisible(find.text('复制继续命令'));
      await tester.pumpAndSettle();
      await tester.tap(find.text('复制继续命令'));
      await tester.pumpAndSettle();
      expect(copied, 'codex resume 019a-session-question');
      expect(find.text('继续命令已复制'), findsOneWidget);
      expect(tester.takeException(), isNull);
    },
  );

  testWidgets(
    'session page shows turns, code in mono, composer, and copies the resume command',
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
      await _pump(
        tester,
        initial:
            '/session/${Uri.encodeComponent('claude:5b1c2d3e-0000-4000-8000-000000000001')}',
      );
      expect(find.text(_fixture('agent_session.json')['title'] as String), findsNWidgets(2));
      expect(
        find.text('claude · xuanwu · feat/mobile-app · xiaobei-linux'),
        findsOneWidget,
      );
      expect(find.textContaining('会话开着'), findsOneWidget);
      expect(find.text('好，顺便补个截图测试'), findsOneWidget);
      final code = tester.widget<Text>(
        find.text('padding: const EdgeInsets.all(XwSpace.gutter),'),
      );
      expect(code.style?.fontFamily, 'JetBrains Mono');
      expect(find.byType(TextField), findsOneWidget);
      expect(find.byTooltip('复制继续命令'), findsOneWidget);
      await tester.tap(find.byTooltip('复制继续命令'));
      await tester.pumpAndSettle();
      expect(copied, 'claude --resume 5b1c2d3e-0000-4000-8000-000000000001');
      expect(find.byTooltip('已复制'), findsOneWidget);
    },
  );
}
