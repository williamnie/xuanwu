import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:xuanwu_mobile/app/app.dart';
import 'package:xuanwu_mobile/app/providers.dart';
import 'package:xuanwu_mobile/contract/app_contract.dart';
import 'package:xuanwu_mobile/data/feed_repository.dart';
import 'package:xuanwu_mobile/data/hub_client.dart';
import 'package:xuanwu_mobile/data/pairing.dart';
import 'package:xuanwu_mobile/features/pairing/pair_page.dart';
import 'package:xuanwu_mobile/features/thread/demo_pairing_page.dart';
import 'package:xuanwu_mobile/features/thread/thread_screen.dart';
import 'package:xuanwu_mobile/state/feed_state.dart';

class _Connection extends HubConnectionNotifier {
  int disconnects = 0;
  @override
  Future<void> disconnect() async {
    disconnects++;
    state = null;
  }

  void replace(HubConnection next) => state = next;
}

class _LateResponse extends DemoFeedRepository {
  _LateResponse()
    : super(
        page: FeedPage(items: const [], status: AppStatus.empty),
      );
  final response = Completer<void>();
  @override
  Stream<StreamEvent> events() => const Stream.empty();
  @override
  Future<void> say(String text, {AppCard? card}) => response.future;
}

class _SlowClear extends PairingStore {
  final finish = Completer<void>();
  int clears = 0;
  @override
  Future<void> clear() {
    clears++;
    return finish.future;
  }
}

void main() {
  testWidgets('演示 401 经过故障菜单和实际首页，重新连接不清理设备注册或访问配对存储', (tester) async {
    tester.view
      ..physicalSize = const Size(390, 844)
      ..devicePixelRatio = 1;
    addTearDown(tester.view.reset);
    final connection = _Connection();
    await tester.pumpWidget(
      ProviderScope(
        overrides: [
          hubConnectionProvider.overrideWith(() => connection),
          pairingStoreProvider.overrideWith(
            (_) => throw StateError('演示不应访问配对存储'),
          ),
        ],
        child: const XuanwuApp(),
      ),
    );
    await tester.pumpAndSettle();
    await tester.tap(find.byTooltip('演示故障'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('配对失效'));
    await tester.pumpAndSettle();
    await tester.pump(const Duration(seconds: 1));
    await tester.tap(find.text('发到 支付值班群'));
    await tester.pumpAndSettle();
    expect(find.byType(DemoPairingPage), findsOneWidget);
    expect(find.byType(PairPage), findsNothing);
    final container = ProviderScope.containerOf(
      tester.element(find.byType(DemoPairingPage)),
    );
    final expiredRepo = container.read(feedRepositoryProvider);
    await tester.binding.handlePopRoute();
    await tester.pumpAndSettle();
    expect(find.text('还没连接电脑'), findsOneWidget);
    await tester.tap(find.text('连接演示'));
    await tester.pumpAndSettle();
    expect(find.byType(DemoPairingPage), findsOneWidget);
    await tester.tap(find.text('重新连接演示'));
    await tester.pumpAndSettle();
    expect(find.byType(ThreadScreen), findsOneWidget);
    expect(find.text('发到 支付值班群'), findsOneWidget);
    expect(container.read(demoPairingExpiredProvider), isFalse);
    expect(container.read(feedRepositoryProvider), isNot(same(expiredRepo)));
    expect(connection.disconnects, 0);
  }, skip: !demoMode);

  test('原 hub 的发言延迟返回 401，不应断开随后建立的配对', () async {
    final old = _LateResponse(), next = _LateResponse();
    final firstHub = HubConnection(
      baseUrl: Uri.parse('http://first.test'),
      token: 'a',
    );
    final nextHub = HubConnection(
      baseUrl: Uri.parse('http://next.test'),
      token: 'b',
    );
    final connection = _Connection();
    final container = ProviderContainer(
      overrides: [
        initialConnectionProvider.overrideWithValue(firstHub),
        hubConnectionProvider.overrideWith(() => connection),
        feedRepositoryProvider.overrideWith(
          (ref) => identical(ref.watch(hubConnectionProvider), firstHub)
              ? old
              : next,
        ),
      ],
    );
    addTearDown(container.dispose);
    final controller = container.read(feedControllerProvider.notifier);
    final late = expectLater(
      controller.say('原对话'),
      throwsA(isA<HubUnauthorized>()),
    );
    connection.replace(nextHub);
    container.read(feedControllerProvider);
    old.response.completeError(const HubUnauthorized());
    await late;
    expect(connection.disconnects, 0);
    expect(container.read(hubConnectionProvider), same(nextHub));
  }, skip: demoMode);
  testWidgets('真实仓库收到 401，路由卸下首页且不读取空配对', (tester) async {
    final connection = _Connection();
    await tester.pumpWidget(
      ProviderScope(
        overrides: [
          initialConnectionProvider.overrideWithValue(
            HubConnection(
              baseUrl: Uri.parse('http://unit-test.local'),
              token: 'a',
            ),
          ),
          hubConnectionProvider.overrideWith(() => connection),
        ],
        child: const XuanwuApp(),
      ),
    );
    await tester.pump();
    await tester.pump();
    final container = ProviderScope.containerOf(
      tester.element(find.byType(XuanwuApp)),
    );
    container
        .read(feedControllerProvider.notifier)
        .reportUnauthorized(const HubUnauthorized());
    await tester.pumpAndSettle();
    expect(find.byType(PairPage), findsOneWidget);
    expect(find.byType(ThreadScreen), findsNothing);
    expect(tester.takeException(), isNull);
    // 未配对前的首次快照在测试 HTTP client 下会退避，两秒后发现 generation 已切换。
    await tester.pump(const Duration(seconds: 2));
  }, skip: demoMode);
  testWidgets('同一配对的多个 401 只清一次设备存储', (tester) async {
    final store = _SlowClear();
    final container = ProviderContainer(
      overrides: [
        initialConnectionProvider.overrideWithValue(
          HubConnection(
            baseUrl: Uri.parse('http://unit-test.local'),
            token: 'a',
          ),
        ),
        pairingStoreProvider.overrideWithValue(store),
      ],
    );
    addTearDown(container.dispose);
    final connection = container.read(hubConnectionProvider.notifier);
    final done = Future.wait([
      connection.disconnect(),
      connection.disconnect(),
    ]);
    await tester.pump();
    store.finish.complete();
    await tester.pump();
    await done;
    expect(store.clears, 1);
  }, skip: demoMode);
}
