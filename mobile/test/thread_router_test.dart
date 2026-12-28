import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:firebase_messaging/firebase_messaging.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:xuanwu_mobile/state/composer_attachments.dart';
import 'package:xuanwu_mobile/features/thread/attachment_views.dart';
import 'package:xuanwu_mobile/state/assistant_name.dart';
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
import 'package:xuanwu_mobile/state/foreground_notice.dart';
import 'package:xuanwu_mobile/state/run_state.dart';
import 'package:xuanwu_mobile/state/thread_state.dart';
import 'package:xuanwu_mobile/state/theme_mode_state.dart';

class _Feed extends DemoFeedRepository {
  _Feed(List<FeedItem> items)
    : super(
        page: FeedPage(items: items, status: AppStatus.empty),
      );
  final updates = StreamController<StreamEvent>.broadcast();
  int unpairedReads = 0;

  @override
  Stream<StreamEvent> events() => updates.stream;

  final uploads = <String, Completer<AppAttachment>>{};
  final sent = <(String, List<AppAttachment>)>[];

  @override
  Future<AppAttachment> upload(String filePath, String filename) => (uploads[filename] = Completer<AppAttachment>()).future;

  @override
  Future<void> sayWithAttachments(String text, List<AppAttachment> attachments, {AppCard? card}) async {
    sent.add((text, attachments));
    final now = DateTime.utc(2026, 11, 28, 10).toIso8601String();
    updates.add(FeedUpsert(MessageItem(id: 'u-${sent.length}', at: now, speaker: Speaker.user, text: text, attachments: attachments)));
  }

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

class _Pickers extends AttachmentPickers {
  List<LocalFile> next = const [];
  @override
  Future<List<LocalFile>> files() async => next;
  @override
  Future<List<LocalFile>> gallery(int remaining) async => next;
}

Json _fixture(String name) =>
    jsonDecode(File('contract/fixtures/$name.json').readAsStringSync()) as Json;

Future<(ProviderContainer, _Feed)> _launch(
  WidgetTester tester, {
  String path = '/',
  bool paired = true,
  List<FeedItem> initialItems = const [],
  Future<void> Function()? playSound,
  ThemeMode initialTheme = ThemeMode.system,
  String? assistantName,
  AttachmentPickers? pickers,
}) async {
  tester.platformDispatcher.defaultRouteNameTestValue = path;
  addTearDown(tester.platformDispatcher.clearDefaultRouteNameTestValue);
  tester.view
    ..physicalSize = const Size(390, 844)
    ..devicePixelRatio = 1;
  addTearDown(tester.view.reset);
  final repo = _Feed(initialItems);
  addTearDown(repo.updates.close);
  await tester.pumpWidget(
    ProviderScope(
      overrides: [
        if (playSound != null) foregroundSoundProvider.overrideWithValue(playSound),
        assistantNameLoaderProvider.overrideWithValue(() async => assistantName),
        if (pickers != null) attachmentPickersProvider.overrideWithValue(pickers),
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

  for (final path in [
    '/?focus=agent_session%3Acodex%3Acold',
    '/card/agent_session%3Acodex%3Acold',
  ]) {
    testWidgets('会话通知冷启动直达详情 $path', (tester) async {
      await _launch(tester, path: path);
      expect(tester.widget<AgentSessionPage>(find.byType(AgentSessionPage)).sessionId, 'codex:cold');
      await tester.binding.handlePopRoute();
      await tester.pumpAndSettle();
      expect(find.byType(ThreadScreen), findsOneWidget);
    });
  }

  testWidgets('普通通知定位动态，未在 feed 的会话从其它页面直达详情，自检去个人中心', (tester) async {
    final (container, _) = await _launch(tester);
    final notifications = container.read(pushControllerProvider.notifier);
    notifications.openNotification(const RemoteMessage(data: {'card_id': 'work:42'}));
    await tester.pumpAndSettle();
    expect(tester.widget<ThreadScreen>(find.byType(ThreadScreen)).initialCardId, 'work:42');
    container.read(routerProvider).go('/me');
    await tester.pumpAndSettle();
    for (final key in ['claude:demo', 'codex:other:session', 'session:${'a' * 64}']) {
      final lifecycle = container.read(appForegroundProvider.notifier);
      lifecycle.lifecycle(AppLifecycleState.paused);
      notifications.openNotification(RemoteMessage(data: {'card_id': '$agentSessionCardPrefix$key'}));
      lifecycle.lifecycle(AppLifecycleState.resumed);
      await tester.pumpAndSettle();
      expect(tester.widget<AgentSessionPage>(find.byType(AgentSessionPage)).sessionId, key);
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
  test('会话通知只接收完整的小写新编号', () {
    for (final bad in ['a' * 63, 'A' * 64, '${'b' * 64}/extra']) {
      expect(cardNotificationLocation('agent_session:session:$bad'), startsWith('/?focus='));
    }
    expect(cardNotificationLocation('agent_session:session:${'f' * 64}'), '/session/session%3A${'f' * 64}');
  });
  testWidgets('完成会话在主信息流占一行、弹一次前台横幅，也可从顶栏入口查看并直达详情', (tester) async {
    final (container, repo) = await _launch(tester);
    final card = AppCard.fromJson(_fixture('agent_session_card'));
    repo.updates.add(FeedUpsert(CardItem(id: card.id, at: card.updatedAt, card: card)));
    await tester.pumpAndSettle();
    expect(find.byKey(const ValueKey('foreground-notice')), findsOneWidget);
    container.read(foregroundNoticesProvider.notifier).clear();
    await tester.pumpAndSettle();
    expect(find.text(card.headline), findsOneWidget, reason: '主信息流里有这一行');
    // 通知仍可直达详情，返回后回到首页。
    container.read(pushControllerProvider.notifier).openNotification(
      RemoteMessage(data: {'card_id': card.id}),
    );
    await tester.pumpAndSettle();
    expect(tester.widget<AgentSessionPage>(find.byType(AgentSessionPage)).sessionId, card.subject.id);
    await tester.binding.handlePopRoute();
    await tester.pumpAndSettle();
    expect(find.byType(ThreadScreen), findsOneWidget);
    // 点顶栏终端按钮进入独立会话列表页。
    await tester.tap(find.byKey(const ValueKey('header-sessions-btn')));
    await tester.pumpAndSettle();
    expect(find.text('电脑上的会话'), findsOneWidget);
  });
  testWidgets('前台 SSE 提醒可从任意页进入提问会话，重复快照和 FCM 不再打扰', (tester) async {
    var sounds = 0;
    final (container, repo) = await _launch(tester, path: '/me', playSound: () async { sounds++; });
    expect(find.byKey(const ValueKey('foreground-notice')), findsNothing);
    final card = AppCard.fromJson({..._fixture('agent_session_question_card'), 'id': 'legacy-feed-card'});
    final item = CardItem(id: card.id, at: card.updatedAt, card: card);
    repo.updates.add(FeedUpsert(item));
    await tester.pumpAndSettle();
    expect(find.text('会话在问你'), findsOneWidget);
    expect(sounds, 1);
    await tester.tap(find.text('会话在问你'));
    await tester.pumpAndSettle();
    expect(tester.widget<AgentSessionPage>(find.byType(AgentSessionPage)).sessionId, card.subject.id);
    repo.updates.add(FeedUpsert(item));
    container.read(foregroundNoticesProvider.notifier).fromPush('$agentSessionCardPrefix${card.subject.id}');
    await tester.pumpAndSettle();
    expect(find.byKey(const ValueKey('foreground-notice')), findsNothing);
    expect(sounds, 1);
  });

  testWidgets('前台横幅向两侧或向上滑动只关闭提醒，短滑回弹，新提醒独立', (tester) async {
    final (container, _) = await _launch(tester, path: '/me');
    final notices = container.read(foregroundNoticesProvider.notifier);
    final banner = find.byKey(const ValueKey('foreground-notice'));
    for (final offset in [const Offset(-240, 0), const Offset(240, 0), const Offset(0, -70)]) {
      notices.fromPush('push-test');
      await tester.pumpAndSettle();
      await tester.drag(banner, const Offset(25, 0));
      await tester.pumpAndSettle();
      expect(banner, findsOneWidget);
      await tester.drag(banner, offset);
      await tester.pumpAndSettle();
      expect(banner, findsNothing);
      expect(find.byType(MePage), findsOneWidget);
    }
    notices.fromPush('card-a');
    await tester.pumpAndSettle();
    await tester.drag(banner, const Offset(-240, 0));
    notices.fromPush('card-b');
    await tester.pumpAndSettle();
    expect(container.read(foregroundNoticesProvider)?.id, 'card-b');
    expect(banner.hitTestable(), findsOneWidget);
  });

  testWidgets('同毫秒的问答在首次加载及实时补发后始终先问后答', (tester) async {
    const at = '2026-11-09T08:55:42.258Z';
    const question = MessageItem(id: 'turn:0', at: at, speaker: Speaker.user, text: '请检查链接');
    const answer = MessageItem(id: 'turn:1', at: at, speaker: Speaker.xuanwu, text: '请把链接发给我');
    final (_, repo) = await _launch(tester, path: '/?pane=chat', initialItems: [answer, question]);
    void expectQuestionFirst() {
      expect(tester.getCenter(find.text(question.text)).dy,
          lessThan(tester.getCenter(find.text(answer.text)).dy));
    }
    expectQuestionFirst();
    for (final item in [answer, question]) {
      repo.updates.add(FeedUpsert(item));
      await tester.pumpAndSettle();
      expectQuestionFirst();
    }
  });

  testWidgets('对话内实时显示玄武回复，不弹提醒也不响铃', (tester) async {
    var sounds = 0;
    final (_, repo) = await _launch(tester, path: '/?pane=chat', playSound: () async { sounds++; });
    repo.updates.add(const FeedUpsert(MessageItem(id: 'self', speaker: Speaker.user,
        text: '查一下', at: '2026-11-09T20:00:00Z')));
    await tester.pumpAndSettle();
    expect(sounds, 0);
    repo.updates.add(const FeedUpsert(MessageItem(id: 'reply', speaker: Speaker.xuanwu,
        text: '检索结果', at: '2026-11-09T20:00:01Z')));
    await tester.pumpAndSettle();
    expect(find.text('玄武有新回复'), findsNothing);
    await tester.pumpAndSettle();
    expect(find.text('检索结果').hitTestable(), findsOneWidget);
    expect(sounds, 0);
  });

  testWidgets('对话里加图片和文件：传完才能发，只发附件也行，气泡里显示，超出 10 个不收', (tester) async {
    final pickers = _Pickers();
    final (_, repo) = await _launch(tester, path: '/?pane=chat', pickers: pickers);
    Future<void> pick(String source) async {
      await tester.tap(find.byTooltip('添加图片或文件'));
      await tester.pumpAndSettle();
      await tester.tap(find.text(source));
      // 上传中的进度条一直在动，不能等 settle。
      for (var i = 0; i < 5; i++) {
        await tester.pump(const Duration(milliseconds: 200));
      }
    }
    pickers.next = [(path: '/nonexistent/a.png', name: 'a.png'), (path: '/nonexistent/error.log', name: 'error.log')];
    await pick('选文件');
    expect(find.bySemanticsLabel(RegExp('文件 error.log，上传中')), findsOneWidget);
    IconButton send() => tester.widget<IconButton>(find.widgetWithIcon(IconButton, Icons.arrow_upward_rounded));
    expect(send().onPressed, isNull);
    repo.uploads['a.png']!.complete(const AppAttachment(id: 'up-a', kind: AttachmentKind.image, name: 'a.png', mime: 'image/png', size: 10));
    repo.uploads['error.log']!.completeError(const HubRequestFailed(400, '文件不能超过 20MB'));
    await tester.pumpAndSettle();
    expect(find.text('文件不能超过 20MB'), findsOneWidget);
    expect(send().onPressed, isNull);
    await tester.tap(find.bySemanticsLabel(RegExp('error.log，上传失败')));
    await tester.pump(const Duration(milliseconds: 200));
    repo.uploads['error.log']!.complete(const AppAttachment(id: 'up-log', kind: AttachmentKind.file, name: 'error.log', mime: 'text/plain', size: 2048));
    await tester.pumpAndSettle();
    expect(send().onPressed, isNotNull);
    await tester.tap(find.byTooltip('发送'));
    await tester.pumpAndSettle();
    expect(repo.sent.single.$1, '');
    expect(repo.sent.single.$2.map((a) => a.id), ['up-a', 'up-log']);
    expect(find.text('error.log'), findsOneWidget);
    expect(find.text('2 KB'), findsOneWidget);
    expect(find.bySemanticsLabel(RegExp('上传中|上传失败')), findsNothing);

    pickers.next = [for (var i = 0; i < 12; i++) (path: '/nonexistent/n$i.txt', name: 'n$i.txt')];
    await pick('选文件');
    expect(repo.uploads.keys.where((name) => name.startsWith('n')), hasLength(10));
    expect(find.textContaining('多出的 2 个没加上'), findsOneWidget);
    expect(tester.widget<IconButton>(find.widgetWithIcon(IconButton, Icons.add_rounded)).onPressed, isNull);
  });

  testWidgets('助理改名后首页与输入框都用新名字', (tester) async {
    final (_, repo) = await _launch(tester, assistantName: '小北');
    expect(find.text('小北'), findsOneWidget);
    expect(find.text('玄武'), findsNothing);
    expect(find.text('对小北说点什么'), findsOneWidget);
    repo.updates.add(const FeedUpsert(MessageItem(id: 'reply-name', speaker: Speaker.xuanwu,
        text: '好了', at: '2026-11-09T20:00:01Z')));
    await tester.pumpAndSettle();
    expect(find.text('好了'), findsOneWidget);
  });

  testWidgets('单流首页直接显示玄武新回复，无需切 Tab 提示', (tester) async {
    var sounds = 0;
    final (_, repo) = await _launch(tester, playSound: () async { sounds++; });
    repo.updates.add(const FeedUpsert(MessageItem(id: 'reply-feed', speaker: Speaker.xuanwu,
        text: '查好了\n第二行直接可见', at: '2026-11-09T20:00:01Z')));
    await tester.pumpAndSettle();
    expect(find.textContaining('第二行直接可见').hitTestable(), findsOneWidget);
    expect(sounds, 0);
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
    repo.updates.addError(HubUnauthorized());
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

  test('新玄武的提醒没有卡，点开落到对话', () {
    expect(cardNotificationLocation('chat'), '/?pane=chat');
    expect(cardNotificationLocation('A5'), '/?focus=A5');
  });
}
