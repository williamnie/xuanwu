import 'dart:async';
import 'dart:io';
import 'package:firebase_core/firebase_core.dart';
import 'package:firebase_messaging/firebase_messaging.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import '../app/providers.dart';
import '../app/router.dart';
import '../contract/app_contract.dart';
import '../data/hub_client.dart';

final pushAvailableProvider = Provider<bool>((ref) => false);
Future<bool> initializePush() async {
  if (demoMode || !Platform.isAndroid) return false;
  try { await Firebase.initializeApp(); return true; } catch (_) { return false; }
}

class PushController extends Notifier<String> {
  Timer? _heartbeat;
  @override
  String build() {
    final available = ref.watch(pushAvailableProvider);
    final connection = ref.watch(hubConnectionProvider);
    final online = ref.watch(appForegroundProvider);
    if (!available || connection == null) return '推送暂不可用，对话仍会实时更新';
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
        state = granted ? '已开启 · 通知不含消息正文' : '通知未开启，后台有事时无法提醒你';
        final token = granted ? await FirebaseMessaging.instance.getToken() : null;
        if (!disposed) await client.postJson('/api/app/push-token', PushTokenRequest(token).toJson());
        final health = PushHealth.fromJson(await client.getJson('/api/app/push-health'));
        if (!disposed) state = '${granted ? "已开启 · 通知不含消息正文" : "通知未开启，后台有事时无法提醒你"}\n${health.label}${health.lastFailureAt == null ? "" : "\n最近失败：${health.lastFailureAt}"}';
      } catch (_) { if (!disposed) state = '推送连接暂不可用，回到 App 后会重试'; }
    }
    Future<void> presence() async {
      try { await client.postJson('/api/app/presence', PresenceRequest(online).toJson()); } catch (_) {}
    }
    unawaited(Future<void>(() async { await presence(); if (!disposed) await register(); }));
    if (online) _heartbeat = Timer.periodic(const Duration(seconds: 30), (_) { unawaited(presence()); unawaited(register()); });
    final refresh = FirebaseMessaging.instance.onTokenRefresh.listen((_) => unawaited(register()));
    final opened = FirebaseMessaging.onMessageOpenedApp.listen(_open);
    final foreground = FirebaseMessaging.onMessage.listen((message) {
      if (message.data['card_id'] == 'push-test') ref.read(pushTestReceiptProvider.notifier).received();
    });
    unawaited(FirebaseMessaging.instance.getInitialMessage().then((message) { if (!disposed && message != null) _open(message); }));
    ref.onDispose(() { unawaited(refresh.cancel()); unawaited(opened.cancel()); unawaited(foreground.cancel()); });
    return '正在连接推送';
  }
  void _open(RemoteMessage message) {
    final id = message.data['card_id'];
    if (id is! String || id.isEmpty || id.length > 512) return;
    final router = ref.read(routerProvider);
    if (id == 'push-test') {
      ref.read(pushTestReceiptProvider.notifier).received();
      router.go('/me');
      return;
    }
    // 桌面会话跑完的提醒直接进只读会话页（ADR 2.11），返回时回到对话。
    if (id.startsWith(agentSessionCardPrefix)) {
      router.go('/');
      router.push('/session/${Uri.encodeComponent(id.substring(agentSessionCardPrefix.length))}');
      return;
    }
    router.go(Uri(path: '/', queryParameters: {'card': id}).toString());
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
    if (connection == null) throw const HubUnauthorized();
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
