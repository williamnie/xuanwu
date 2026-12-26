import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';
import 'package:xuanwu_mobile/app/providers.dart';
import 'package:xuanwu_mobile/contract/app_contract.dart';
import 'package:xuanwu_mobile/data/feed_repository.dart';
import 'package:xuanwu_mobile/data/hub_client.dart';
import 'package:xuanwu_mobile/design/theme.dart';
import 'package:xuanwu_mobile/features/approval/approval_sheet.dart';

Json _approvalJson() => jsonDecode(File('contract/fixtures/approval_card.json').readAsStringSync()) as Json;
CardItem _item(Json card) => CardItem(id: card['id'] as String, at: card['updated_at'] as String, card: AppCard.fromJson(card));

class _Repo implements FeedRepository {
  final events$ = StreamController<StreamEvent>.broadcast();
  final decided = <CardDecisionRequest>[];
  @override
  Future<FeedPage> load() async => FeedPage(items: const [], status: AppStatus.empty);
  @override
  Stream<StreamEvent> events() => events$.stream;
  @override
  Future<void> decide(AppCard card, CardDecisionRequest request) async {
    decided.add(request);
    events$.add(FeedRemove(card.id));
  }
  @override
  Future<void> say(String text, {AppCard? card}) async {}
  @override
  Future<void> followup(AppCard card) async {}
  @override
  Future<void> undoNote(String href) async {}
  @override
  Future<void> markBriefRead(int briefId) async {}
}

Future<(GoRouter, _Repo)> _pump(WidgetTester tester, {String initial = '/'}) async {
  tester.view..physicalSize = const Size(390, 844)..devicePixelRatio = 1;
  addTearDown(tester.view.reset);
  final repo = _Repo();
  final router = GoRouter(initialLocation: initial, routes: [
    GoRoute(path: '/', builder: (_, _) => const Scaffold(body: Text('home'))),
    GoRoute(path: '/run/:id', builder: (_, state) => Scaffold(body: Text('run ${state.pathParameters['id']}'))),
  ]);
  addTearDown(router.dispose);
  await tester.pumpWidget(ProviderScope(
    overrides: [
      initialConnectionProvider.overrideWithValue(HubConnection(baseUrl: Uri.parse('http://hub.test'), token: 't')),
      feedRepositoryProvider.overrideWithValue(repo),
    ],
    child: MaterialApp.router(
      theme: buildXwTheme(Brightness.dark),
      routerConfig: router,
      builder: (context, child) => ApprovalGate(router: router, child: child!),
    ),
  ));
  await tester.pumpAndSettle();
  return (router, repo);
}

/// 你自己开的 codex 会话里弹的批准：subject 是会话，但它是要点的批准，不是「会话在问你」的提醒。
Json _sessionApproval() => {
  ..._approvalJson()..remove('run_ref'),
  'id': 'approval:session:m1:a1',
  'intent': 'session_approval',
  'subject_ref': {'type': 'agent_session', 'id': 'codex:s1'},
  'headline': 'Codex 想跑一条命令',
  'choices': [
    {'id': 'once', 'label': '只这一次', 'risk': 'low'},
    {'id': 'all', 'label': '以后都行', 'risk': 'high'},
  ],
  'default_choice': 'once',
  'primary': {'label': '同意', 'decision': 'approve'},
  'secondary': [{'label': '不同意', 'decision': 'reject'}],
};

void main() {
  testWidgets('自己会话里的批准：弹层有同意、不同意和几种同意法，选哪种就送哪种', (tester) async {
    final (_, repo) = await _pump(tester);
    final item = _item(_sessionApproval());
    expect(item.card.isAgentSession, isFalse);
    repo.events$.add(FeedUpsert(item));
    await tester.pumpAndSettle();
    expect(find.text('看会话'), findsNothing);
    expect(find.text('不同意'), findsOneWidget);
    await tester.tap(find.text('以后都行'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('同意'));
    await tester.pumpAndSettle();
    expect(repo.decided.single.decision, Decision.approve);
    expect(repo.decided.single.choiceId, 'all');
    expect(find.byType(ApprovalSheet), findsNothing);
  });

  testWidgets('a new permission request pops the sheet; reject sends no Inbox reason and closes it', (tester) async {
    final (_, repo) = await _pump(tester);
    expect(find.byType(ApprovalSheet), findsNothing);
    repo.events$.add(FeedUpsert(_item(_approvalJson())));
    await tester.pumpAndSettle();
    expect(find.byType(ApprovalSheet), findsOneWidget);
    expect(find.text('codex 想执行一条命令'), findsOneWidget);
    expect(find.text('git push origin fix/mobile-layout'), findsOneWidget);
    await tester.tap(find.text('拒绝'));
    await tester.pumpAndSettle();
    expect(repo.decided.single.decision, Decision.reject);
    expect(repo.decided.single.reason, isNull);
    expect(find.byType(ApprovalSheet), findsNothing);
  });

  testWidgets('dismissed card does not pop again on update; another request does', (tester) async {
    final (_, repo) = await _pump(tester);
    final json = _approvalJson();
    repo.events$.add(FeedUpsert(_item(json)));
    await tester.pumpAndSettle();
    await tester.tap(find.text('稍后再说'));
    await tester.pumpAndSettle();
    expect(find.byType(ApprovalSheet), findsNothing);
    repo.events$.add(FeedUpsert(_item({...json, 'updated_at': '2026-11-06T00:00:01.000Z'})));
    await tester.pumpAndSettle();
    expect(find.byType(ApprovalSheet), findsNothing);
    repo.events$.add(FeedUpsert(_item({...json, 'id': 'approval:second', 'headline': 'codex 想改文件'})));
    await tester.pumpAndSettle();
    expect(find.text('codex 想改文件'), findsOneWidget);
  });

  testWidgets('sheet closes itself when the request is resolved elsewhere', (tester) async {
    final (_, repo) = await _pump(tester);
    repo.events$.add(FeedUpsert(_item(_approvalJson())));
    await tester.pumpAndSettle();
    expect(find.byType(ApprovalSheet), findsOneWidget);
    repo.events$.add(const FeedRemove('approval:demo-push'));
    await tester.pumpAndSettle();
    expect(find.byType(ApprovalSheet), findsNothing);
  });

  testWidgets('no pop while viewing that run; open-run link closes the sheet and navigates', (tester) async {
    final runId = Uri.encodeComponent('xw:run:issue_runs:mobile-demo');
    final (router, repo) = await _pump(tester, initial: '/run/$runId');
    repo.events$.add(FeedUpsert(_item(_approvalJson())));
    await tester.pumpAndSettle();
    expect(find.byType(ApprovalSheet), findsNothing);

    router.go('/');
    await tester.pumpAndSettle();
    repo.events$.add(FeedUpsert(_item({..._approvalJson(), 'id': 'approval:other'})));
    await tester.pumpAndSettle();
    expect(find.byType(ApprovalSheet), findsOneWidget);
    await tester.tap(find.text('看 codex 的进度'));
    await tester.pumpAndSettle();
    expect(find.byType(ApprovalSheet), findsNothing);
    expect(find.text('run xw:run:issue_runs:mobile-demo'), findsOneWidget);
  });
}
