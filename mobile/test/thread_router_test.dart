import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:firebase_messaging/firebase_messaging.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:xuanwu_mobile/app/app.dart';
import 'package:xuanwu_mobile/app/providers.dart';
import 'package:xuanwu_mobile/app/router.dart';
import 'package:xuanwu_mobile/contract/agent_session_contract.dart';
import 'package:xuanwu_mobile/contract/app_contract.dart';
import 'package:xuanwu_mobile/contract/run_contract.dart';
import 'package:xuanwu_mobile/data/agent_session_repository.dart';
import 'package:xuanwu_mobile/data/run_repository.dart';
import 'package:xuanwu_mobile/data/feed_repository.dart';
import 'package:xuanwu_mobile/data/hub_client.dart';
import 'package:xuanwu_mobile/data/thread_demo_items.dart';
import 'package:xuanwu_mobile/features/approval/approval_sheet.dart';
import 'package:xuanwu_mobile/features/feed/conversation_screen.dart';
import 'package:xuanwu_mobile/features/me/me_page.dart';
import 'package:xuanwu_mobile/features/pairing/pair_page.dart';
import 'package:xuanwu_mobile/features/thread/thread_screen.dart';
import 'package:xuanwu_mobile/features/run/run_page.dart';
import 'package:xuanwu_mobile/features/session/agent_session_page.dart';
import 'package:xuanwu_mobile/state/agent_session_state.dart';
import 'package:xuanwu_mobile/state/push_state.dart';
import 'package:xuanwu_mobile/state/run_state.dart';
import 'package:xuanwu_mobile/state/thread_state.dart';
import 'package:xuanwu_mobile/state/theme_mode_state.dart';

class _Feed extends DemoFeedRepository {
  _Feed()
    : super(
        page: FeedPage(items: const [], status: AppStatus.empty),
      );
  final updates = StreamController<StreamEvent>.broadcast();
  int unpairedReads = 0;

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

Json _fixture(String name) =>
    jsonDecode(File('contract/fixtures/$name.json').readAsStringSync()) as Json;

Future<(ProviderContainer, _Feed)> _launch(
  WidgetTester tester, {
  String path = '/',
  bool paired = true,
  ThemeMode initialTheme = ThemeMode.system,
}) async {
  tester.platformDispatcher.defaultRouteNameTestValue = path;
  addTearDown(tester.platformDispatcher.clearDefaultRouteNameTestValue);
  tester.view
    ..physicalSize = const Size(390, 844)
    ..devicePixelRatio = 1;
  addTearDown(tester.view.reset);
  final repo = _Feed();
  addTearDown(repo.updates.close);
  await tester.pumpWidget(
    ProviderScope(
      overrides: [
        initialThemeModeProvider.overrideWithValue(initialTheme),
        initialConnectionProvider.overrideWithValue(
          paired
              ? HubConnection(
                  baseUrl: Uri.parse('http://hub.test'),
                  token: 'test',
                )
              : null,
        ),
        hubConnectionProvider.overrideWith(_Connection.new),
        feedRepositoryProvider.overrideWith((ref) {
          if (!demoMode && ref.watch(hubConnectionProvider) == null) {
            repo.unpairedReads++;
            throw StateError('未配对时不应读取 feed');
          }
          return repo;
        }),
        runRepositoryProvider.overrideWithValue(
          DemoRunRepository(
            timeline: RunTimeline.fromJson(_fixture('run_timeline')),
          ),
        ),
        agentSessionRepositoryProvider.overrideWithValue(
          DemoAgentSessionRepository(
            session: AgentSession.fromJson(_fixture('agent_session')),
          ),
        ),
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
  testWidgets('从个人中心切换外观、重启恢复，自动模式随系统变化', (tester) async {
    FlutterSecureStorage.setMockInitialValues({});
    addTearDown(tester.platformDispatcher.clearPlatformBrightnessTestValue);
    tester.platformDispatcher.platformBrightnessTestValue = Brightness.light;
    Brightness brightness(Type page) =>
        Theme.of(tester.element(find.byType(page))).brightness;

    await _launch(tester, initialTheme: await readThemeMode());
    await tester.tap(find.byTooltip('我'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('深色'));
    await tester.pumpAndSettle();
    expect(brightness(MePage), Brightness.dark);
    await tester.tap(find.text('回到对话'));
    await tester.pumpAndSettle();
    expect(brightness(ThreadScreen), Brightness.dark);

    await tester.pumpWidget(const SizedBox.shrink());
    await _launch(tester, path: '/me', initialTheme: await readThemeMode());
    expect(brightness(MePage), Brightness.dark);
    tester.platformDispatcher.platformBrightnessTestValue = Brightness.dark;
    await tester.tap(find.text('浅色'));
    await tester.pumpAndSettle();
    expect(brightness(MePage), Brightness.light);
    expect(await readThemeMode(), ThemeMode.light);
    await tester.tap(find.text('自动'));
    await tester.pumpAndSettle();
    expect(brightness(MePage), Brightness.dark);
    expect(await readThemeMode(), ThemeMode.system);
    tester.platformDispatcher.platformBrightnessTestValue = Brightness.light;
    await tester.pumpAndSettle();
    expect(brightness(MePage), Brightness.light);
  });

  for (final path in [
    '/?card=inbox%3Areview%2F42',
    '/card/inbox%3Areview%2F42',
  ]) {
    testWidgets('未知卡片深链 $path 聚焦新首页', (tester) async {
      final (container, _) = await _launch(tester, path: path);
      expect(find.byType(ConversationScreen), findsNothing);
      expect(
        tester.widget<ThreadScreen>(find.byType(ThreadScreen)).initialCardId,
        'inbox:review/42',
      );
      expect(container.read(routerProvider).canPop(), isFalse);
    });
  }

  for (final (path, page) in [
    ('/me', MePage),
    ('/run/run-42', RunPage),
    ('/session/session-42', AgentSessionPage),
  ]) {
    testWidgets('冷启动 $path 的系统返回回到一条流', (tester) async {
      final (container, _) = await _launch(tester, path: path);
      expect(find.byType(page), findsOneWidget);
      expect(container.read(routerProvider).canPop(), isTrue);
      await tester.binding.handlePopRoute();
      await tester.pumpAndSettle();
      expect(find.byType(ThreadScreen), findsOneWidget);
      expect(container.read(routerProvider).canPop(), isFalse);
    });
  }

  for (final path in ['/', '/pair', '/run/private']) {
    testWidgets('未配对冷启动 $path，退出扫码能回到未连接首页并再次配对', (tester) async {
      final (container, repo) = await _launch(
        tester,
        path: path,
        paired: false,
      );
      expect(find.byType(PairPage), findsOneWidget);
      expect(container.read(routerProvider).canPop(), isTrue);
      await tester.binding.handlePopRoute();
      await tester.pumpAndSettle();
      expect(find.text('还没连接电脑'), findsOneWidget);
      expect(find.byType(ThreadScreen, skipOffstage: false), findsNothing);
      expect(container.read(routerProvider).canPop(), isFalse);
      await tester.tap(find.text('扫码配对'));
      await tester.pumpAndSettle();
      expect(find.byType(PairPage), findsOneWidget);
      expect(repo.unpairedReads, 0);
    }, skip: demoMode);
  }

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

  testWidgets('通知中的普通卡与 agent 会话卡均聚焦新首页，推送自检返回首页', (tester) async {
    final (container, _) = await _launch(tester);
    final notifications = container.read(pushControllerProvider.notifier);
    for (final target in ['work:42', '${agentSessionCardPrefix}claude:demo']) {
      notifications.openNotification(RemoteMessage(data: {'card_id': target}));
      await tester.pumpAndSettle();
      expect(
        tester.widget<ThreadScreen>(find.byType(ThreadScreen)).initialCardId,
        target,
      );
      expect(find.byType(ConversationScreen), findsNothing);
    }
    notifications.openNotification(
      const RemoteMessage(data: {'card_id': 'push-test'}),
    );
    await tester.pumpAndSettle();
    expect(find.byType(MePage), findsOneWidget);
    await tester.binding.handlePopRoute();
    await tester.pumpAndSettle();
    expect(find.byType(ThreadScreen), findsOneWidget);
  });
  testWidgets('手动切到别件后，再点同一通知会再次聚焦且保留首页状态', (tester) async {
    final (container, repo) = await _launch(tester);
    for (final item in threadDemoItems(
      DateTime(2026, 11, 9, 14, 24),
    ).whereType<CardItem>().where((i) => ['zhou', 'mr'].contains(i.card.id))) {
      repo.updates.add(FeedUpsert(item));
    }
    await tester.pumpAndSettle();
    const message = RemoteMessage(data: {'card_id': 'mr'});
    final notifications = container.read(pushControllerProvider.notifier);
    notifications.openNotification(message);
    await tester.pumpAndSettle();
    final model = container.read(threadControllerProvider);
    final screen = tester.state(find.byType(ThreadScreen));
    expect(model.current?.id, 'mr');
    model.select('zhou');
    await tester.pumpAndSettle();
    expect(model.current?.id, 'zhou');
    notifications.openNotification(message);
    await tester.pumpAndSettle();
    expect(model.current?.id, 'mr');
    expect(tester.state(find.byType(ThreadScreen)), same(screen));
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
    repo.permission('approval:old-hub');
    await tester.pumpAndSettle();
    repo.updates.addError(const HubUnauthorized());
    await tester.pumpAndSettle();
    expect(find.byType(PairPage), findsOneWidget);
    expect(find.byType(ThreadScreen), findsNothing);
    // Riverpod 可在连接刚撤销时清理上一代仓库；后续未连接首页不会订阅它。
    final readsAtDisconnect = repo.unpairedReads;
    await tester.binding.handlePopRoute();
    await tester.pumpAndSettle();
    expect(find.text('还没连接电脑'), findsOneWidget);
    expect(find.byType(ThreadScreen, skipOffstage: false), findsNothing);
    expect(repo.unpairedReads, readsAtDisconnect);
    await tester.tap(find.text('扫码配对'));
    await tester.pumpAndSettle();
    expect(find.byType(PairPage), findsOneWidget);
    expect(repo.unpairedReads, readsAtDisconnect);
  }, skip: demoMode);
}
