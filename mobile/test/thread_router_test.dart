import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:xuanwu_mobile/app/app.dart';
import 'package:xuanwu_mobile/app/providers.dart';
import 'package:xuanwu_mobile/app/router.dart';
import 'package:xuanwu_mobile/contract/app_contract.dart';
import 'package:xuanwu_mobile/data/feed_repository.dart';
import 'package:xuanwu_mobile/data/hub_client.dart';
import 'package:xuanwu_mobile/data/thread_demo_items.dart';
import 'package:xuanwu_mobile/features/approval/approval_sheet.dart';
import 'package:xuanwu_mobile/features/feed/conversation_screen.dart';
import 'package:xuanwu_mobile/features/me/me_page.dart';
import 'package:xuanwu_mobile/features/pairing/pair_page.dart';
import 'package:xuanwu_mobile/features/thread/thread_screen.dart';
import 'package:xuanwu_mobile/state/thread_state.dart';

class _Feed extends DemoFeedRepository {
  _Feed()
    : super(
        page: FeedPage(items: const [], status: AppStatus.empty),
      );
  final updates = StreamController<StreamEvent>.broadcast();

  @override
  Stream<StreamEvent> events() => updates.stream;

  void permission(String id) {
    final json = jsonDecode(
      File('contract/fixtures/approval_card.json').readAsStringSync(),
    ) as Json;
    final card = AppCard.fromJson({...json, 'id': id});
    updates.add(FeedUpsert(CardItem(id: id, at: card.updatedAt, card: card)));
  }
}

class _Connection extends HubConnectionNotifier {
  @override
  Future<void> disconnect() async => state = null;
}

Future<(ProviderContainer, _Feed)> _launch(WidgetTester tester) async {
  tester.view
    ..physicalSize = const Size(390, 844)
    ..devicePixelRatio = 1;
  addTearDown(tester.view.reset);
  final repo = _Feed();
  addTearDown(repo.updates.close);
  await tester.pumpWidget(
    ProviderScope(
      overrides: [
        initialConnectionProvider.overrideWithValue(
          HubConnection(baseUrl: Uri.parse('http://hub.test'), token: 'test'),
        ),
        hubConnectionProvider.overrideWith(_Connection.new),
        feedRepositoryProvider.overrideWithValue(repo),
      ],
      child: const XuanwuApp(),
    ),
  );
  await tester.pumpAndSettle();
  final container = ProviderScope.containerOf(
    tester.element(find.byType(XuanwuApp)),
  );
  return (container, repo);
}

void main() {
  testWidgets(
    'normal launch shows the thread; an existing card notification can return to it',
    (tester) async {
      final (container, _) = await _launch(tester);
      expect(find.byType(ThreadScreen), findsOneWidget);
      final router = container.read(routerProvider);
      const target = 'inbox:review/42';
      router.go(Uri(path: '/', queryParameters: {'card': target}).toString());
      await tester.pumpAndSettle();
      expect(
        tester
            .widget<ConversationScreen>(find.byType(ConversationScreen))
            .targetCardId,
        target,
      );
      router.pop();
      await tester.pumpAndSettle();
      expect(find.byType(ThreadScreen), findsOneWidget);
    },
  );

  testWidgets('普通 decide 通知选中对应停靠卡，处理完成后继续留在新首页', (tester) async {
    final (container, repo) = await _launch(tester);
    for (final item in threadDemoItems(
      DateTime(2026, 11, 9, 14, 24),
    ).whereType<CardItem>().where((i) => ['zhou', 'mr'].contains(i.card.id))) {
      repo.updates.add(FeedUpsert(item));
    }
    await tester.pumpAndSettle();
    final router = container.read(routerProvider);
    router.go('/?card=mr');
    await tester.pumpAndSettle();
    expect(find.byType(ConversationScreen), findsNothing);
    expect(
      tester.widget<ThreadScreen>(find.byType(ThreadScreen)).initialCardId,
      'mr',
    );
    expect(container.read(threadControllerProvider).current?.id, 'mr');
    repo.updates.add(const FeedRemove('card-mr'));
    await tester.pumpAndSettle();
    expect(find.byType(ThreadScreen), findsOneWidget);
    expect(container.read(threadControllerProvider).current?.id, 'zhou');
  });

  testWidgets('运行卡与 agent 会话问题的通知仍保留旧详情和返回入口', (tester) async {
    final (container, repo) = await _launch(tester);
    final json = jsonDecode(
      File('contract/fixtures/agent_session_question_card.json')
          .readAsStringSync(),
    ) as Json;
    final session = AppCard.fromJson(json);
    final cases = [
      CardItem(id: session.id, at: session.updatedAt, card: session),
      threadDemoItems(DateTime(2026, 11, 9, 14, 24))
          .whereType<CardItem>()
          .firstWhere((i) => i.card.kind == CardKind.running),
    ];
    for (final item in cases) {
      repo.updates.add(FeedUpsert(item));
      await tester.pumpAndSettle();
      final router = container.read(routerProvider);
      router.go(
        Uri(path: '/', queryParameters: {'card': item.card.id}).toString(),
      );
      await tester.pumpAndSettle();
      expect(
        tester
            .widget<ConversationScreen>(find.byType(ConversationScreen))
            .targetCardId,
        item.card.id,
      );
      router.pop();
      await tester.pumpAndSettle();
      expect(find.byType(ThreadScreen), findsOneWidget);
    }
  });

  testWidgets(
    'permissions stay inline at home and open the sheet on top of settings',
    (tester) async {
      final (container, repo) = await _launch(tester);
      repo.permission('approval:first');
      await tester.pumpAndSettle();
      expect(find.byType(ApprovalSheet), findsNothing);
      repo.updates.add(const FeedRemove('approval:first'));
      await tester.pumpAndSettle();
      unawaited(container.read(routerProvider).push<void>('/me'));
      await tester.pumpAndSettle();
      expect(find.byType(MePage), findsOneWidget);
      repo.permission('approval:second');
      await tester.pumpAndSettle();
      expect(find.byType(ApprovalSheet), findsOneWidget);
    },
  );

  testWidgets('expired pairing takes the thread back to the scanner', (
    tester,
  ) async {
    final (_, repo) = await _launch(tester);
    repo.updates.addError(const HubUnauthorized());
    await tester.pumpAndSettle();
    expect(find.byType(PairPage), findsOneWidget);
    expect(find.byType(ThreadScreen), findsNothing);
  }, skip: demoMode);
}
