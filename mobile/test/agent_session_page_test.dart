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
import 'package:xuanwu_mobile/state/agent_session_state.dart';

Json _fixture(String name) => jsonDecode(File('contract/fixtures/$name').readAsStringSync()) as Json;

class _Repo implements AgentSessionRepository {
  final requested = <String>[];
  AgentSession session = AgentSession.fromJson(_fixture('agent_session.json'));
  @override
  Stream<AgentSession> watch(String id) async* {
    requested.add(id);
    yield session;
  }
}

Future<(GoRouter, _Repo)> _pump(WidgetTester tester, {String initial = '/'}) async {
  tester.view..physicalSize = const Size(390, 844)..devicePixelRatio = 1;
  addTearDown(tester.view.reset);
  final repo = _Repo();
  final card = AppCard.fromJson(_fixture('agent_session_card.json'));
  final router = GoRouter(initialLocation: initial, routes: [
    GoRoute(path: '/', builder: (_, _) => Scaffold(body: ListView(children: [CardView(card: card, onDecision: (_, _, {choiceId}) {})]))),
    GoRoute(path: '/session/:id', builder: (_, state) => AgentSessionPage(sessionId: state.pathParameters['id']!)),
  ]);
  addTearDown(router.dispose);
  await tester.pumpWidget(ProviderScope(
    overrides: [agentSessionRepositoryProvider.overrideWithValue(repo)],
    child: MaterialApp.router(theme: buildXwTheme(Brightness.dark), routerConfig: router),
  ));
  await tester.pumpAndSettle();
  return (router, repo);
}

void main() {
  testWidgets('session card shows the summary and opens the read-only session', (tester) async {
    final (_, repo) = await _pump(tester);
    expect(find.text('claude 在 xuanwu 跑完了，等你看看'), findsOneWidget);
    expect(find.text('知道了'), findsOneWidget);
    await tester.tap(find.text('看会话'));
    await tester.pumpAndSettle();
    expect(repo.requested.single, 'claude:5b1c2d3e-0000-4000-8000-000000000001');
    expect(find.byType(AgentSessionPage), findsOneWidget);
  });

  testWidgets('session page shows turns, code in mono, no composer, and copies the resume command', (tester) async {
    String? copied;
    tester.binding.defaultBinaryMessenger.setMockMethodCallHandler(SystemChannels.platform, (call) async {
      if (call.method == 'Clipboard.setData') copied = (call.arguments as Map)['text'] as String;
      return null;
    });
    await _pump(tester, initial: '/session/${Uri.encodeComponent('claude:5b1c2d3e-0000-4000-8000-000000000001')}');
    expect(find.text('xuanwu · feat/mobile-app · xiaobei-linux'), findsOneWidget);
    expect(find.textContaining('会话开着'), findsOneWidget);
    expect(find.text('好，顺便补个截图测试'), findsOneWidget);
    SelectableText selectable(String text) => tester.widget<SelectableText>(find.ancestor(of: find.text(text), matching: find.byType(SelectableText)));
    expect(selectable('padding: const EdgeInsets.all(XwSpace.gutter),').style?.fontFamily,
        isNot(equals(selectable('好，顺便补个截图测试').style?.fontFamily)));
    expect(find.byType(TextField), findsNothing);
    expect(find.text('回到电脑上继续'), findsOneWidget);
    await tester.tap(find.byTooltip('复制'));
    await tester.pumpAndSettle();
    expect(copied, 'claude --resume 5b1c2d3e-0000-4000-8000-000000000001');
    expect(find.byTooltip('已复制'), findsOneWidget);
  });
}
