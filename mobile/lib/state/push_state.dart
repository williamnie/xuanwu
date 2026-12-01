import 'dart:async';
import 'dart:io';
import 'package:firebase_core/firebase_core.dart';
import 'package:firebase_messaging/firebase_messaging.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import '../app/providers.dart';
import 'foreground_notice.dart';
import '../app/router.dart';
import '../contract/app_contract.dart';
import '../data/hub_client.dart';
import '../l10n/l10n.dart';

final pushAvailableProvider = Provider<bool>((ref) => false);
// Android 插件把最后一条前台消息存在进程级 LiveData，按返回键退出后再进 App（进程仍在、引擎重建）
// 会把旧消息重放给 onMessage。引擎启动前发出的消息当时已由系统通知栏展示过，不再弹前台提示。
DateTime _engineStartedAt = DateTime.now();
bool isReplayedForegroundMessage(DateTime? sentTime, DateTime engineStartedAt) =>
    sentTime != null && sentTime.isBefore(engineStartedAt);

Future<bool> initializePush() async {
  _engineStartedAt = DateTime.now();
  if (demoMode || !Platform.isAndroid) return false;
  try { await Firebase.initializeApp(); return true; } catch (_) { return false; }
}

// 点击通知的订阅跟随配对，而非前后台心跳；冷启动的首条通知只能消费一次。
final _pushMessagesProvider = Provider<void>((ref) {
  if (!ref.watch(pushAvailableProvider) || ref.watch(hubConnectionProvider) == null) return;
  var active = true;
  void open(RemoteMessage message) {
    if (active) ref.read(pushControllerProvider.notifier).openNotification(message);
  }
  final opened = FirebaseMessaging.onMessageOpenedApp.listen(open);
  final foreground = FirebaseMessaging.onMessage.listen((message) {
    final id = message.data['card_id'];
    if (!active || id is! String || id.isEmpty || id.length > 512) return;
    if (isReplayedForegroundMessage(message.sentTime, _engineStartedAt)) return;
    if (id == 'push-test') {
      ref.read(pushTestReceiptProvider.notifier).received();
    }
    ref.read(foregroundNoticesProvider.notifier).fromPush(id);
  });
  unawaited(FirebaseMessaging.instance.getInitialMessage().then((message) {
    if (message != null) open(message);
  }));
  ref.onDispose(() {
    active = false;
    unawaited(opened.cancel());
    unawaited(foreground.cancel());
  });
});

class PushController extends Notifier<String> {
  Timer? _heartbeat;
  int _focusRequest = 0;
  @override
  String build() {
    final available = ref.watch(pushAvailableProvider);
    final connection = ref.watch(hubConnectionProvider);
    ref.watch(_pushMessagesProvider);
    final online = ref.watch(appForegroundProvider);
    if (!available || connection == null) return tr('m.state.push_state.1');
    final client = HubClient(connection);
    var disposed = false;
    ref.onDispose(() { disposed = true; client.close(); _heartbeat?.cancel(); });
    Future<void> register() async {
      try {
        var settings = await FirebaseMessaging.instance.getNotificationSettings();
        if (online && settings.authorizationStatus == AuthorizationStatus.notDetermined) {
          settings = await FirebaseMessaging.instance.requestPermission();
        }
        if (disposed) return;
        final granted = settings.authorizationStatus == AuthorizationStatus.authorized;
        state = granted ? tr('m.state.push_state.2') : tr('m.state.push_state.3');
        final token = granted ? await FirebaseMessaging.instance.getToken() : null;
        if (!disposed) await client.postJson('/api/app/push-token', PushTokenRequest(token).toJson());
        final health = PushHealth.fromJson(await client.getJson('/api/app/push-health'));
        if (!disposed) state = '${granted ? tr('m.state.push_state.2') : tr('m.state.push_state.3')}\n${health.label}${health.lastFailureAt == null ? "" : "\n${tr('m.common.last_failure', {'at': health.lastFailureAt})}"}';
      } catch (_) { if (!disposed) state = tr('m.state.push_state.4'); }
    }
    Future<void> presence() async {
      try { await client.postJson('/api/app/presence', PresenceRequest(online).toJson()); } catch (_) {}
    }
    unawaited(Future<void>(() async { await presence(); if (!disposed) await register(); }));
    if (online) _heartbeat = Timer.periodic(const Duration(seconds: 30), (_) { unawaited(presence()); unawaited(register()); });
    final refresh = FirebaseMessaging.instance.onTokenRefresh.listen((_) => unawaited(register()));
    ref.onDispose(() => unawaited(refresh.cancel()));
    return tr('m.state.push_state.5');
  }
  void openNotification(RemoteMessage message) {
    final id = message.data['card_id'];
    if (id is! String || id.isEmpty || id.length > 512) return;
    final router = ref.read(routerProvider);
    if (ref.read(foregroundNoticesProvider)?.id == id) ref.read(foregroundNoticesProvider.notifier).clear();
    if (id == 'push-test') {
      ref.read(pushTestReceiptProvider.notifier).received();
      router.go('/me');
      return;
    }
    // 普通卡可重复定位；会话直接打开详情。
    router.go(cardNotificationLocation(id), extra: ++_focusRequest);
  }
  void openForegroundNotice(ForegroundNotice notice) {
    ref.read(foregroundNoticesProvider.notifier).clear();
    final location = notice.chat ? '/?pane=chat' :
        notice.id == 'push-test' ? '/me' : cardNotificationLocation(notice.id);
    ref.read(routerProvider).go(location, extra: ++_focusRequest);
  }
  Future<void> enable() async {
    if (!ref.read(pushAvailableProvider)) return;
    final settings = await FirebaseMessaging.instance.requestPermission();
    if (settings.authorizationStatus == AuthorizationStatus.denied) {
      await const MethodChannel('dev.xuanwu/device').invokeMethod<void>('notificationSettings');
    }
    ref.invalidateSelf();
  }
}
final pushControllerProvider = NotifierProvider<PushController, String>(PushController.new);

final pushTestRequestProvider = Provider<Future<PushTestResult> Function()>((ref) {
  final connection = ref.watch(hubConnectionProvider);
  return () async {
    if (connection == null) throw HubUnauthorized();
    final client = HubClient(connection);
    try {
      return PushTestResult.fromJson(await client.postJson('/api/app/push-test', {}).timeout(const Duration(seconds: 35)));
    } finally { client.close(); }
  };
});

class PushTestController extends AsyncNotifier<PushTestResult?> {
  @override
  PushTestResult? build() {
    ref.watch(hubConnectionProvider);
    return null;
  }
  Future<void> send() async {
    if (state.isLoading) return;
    final connection = ref.read(hubConnectionProvider);
    ref.read(pushTestReceiptProvider.notifier).clear();
    state = const AsyncLoading();
    final result = await AsyncValue.guard(ref.read(pushTestRequestProvider));
    if (ref.mounted && identical(connection, ref.read(hubConnectionProvider))) state = result;
  }
}
final pushTestControllerProvider = AsyncNotifierProvider<PushTestController, PushTestResult?>(PushTestController.new);

class PushTestReceipt extends Notifier<bool> {
  @override
  bool build() {
    ref.watch(hubConnectionProvider);
    return false;
  }
  void received() => state = true;
  void clear() => state = false;
}
final pushTestReceiptProvider = NotifierProvider<PushTestReceipt, bool>(PushTestReceipt.new);
