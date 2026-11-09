import 'package:flutter/widgets.dart';
import 'package:firebase_core/firebase_core.dart';
import 'package:firebase_messaging/firebase_messaging.dart';
import 'dart:async';
import '../contract/app_contract.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../data/feed_repository.dart';
import '../data/hub_client.dart';
import '../data/pairing.dart';
import '../data/thread_demo_repository.dart';

/// `--dart-define=XUANWU_DEMO=true`：使用本地的一条流演示仓库。
const bool demoMode = bool.fromEnvironment('XUANWU_DEMO');

/// 演示 401 不应碰同包名下的真实配对、未决发送或 FCM 注册。
class DemoPairingExpired extends Notifier<bool> {
  @override
  bool build() => false;
  void set(bool value) => state = value;
}

final demoPairingExpiredProvider = NotifierProvider<DemoPairingExpired, bool>(DemoPairingExpired.new);

final pairingStoreProvider = Provider<PairingStore>((ref) => PairingStore());

/// 启动时从安全存储读出的配对信息，由 main() 覆盖。
final initialConnectionProvider = Provider<HubConnection?>((ref) => null);

class HubConnectionNotifier extends Notifier<HubConnection?> {
  Future<void> _lastChange = Future.value();

  // 旧设备清理可能在网络上等待数秒。新配对落盘及 FCM 清理必须有固定先后。
  Future<void> _change(Future<void> Function() apply) {
    final changed = _lastChange.then((_) => apply());
    _lastChange = changed.then<void>((_) {}, onError: (Object _, StackTrace _) {});
    return changed;
  }

  @override
  HubConnection? build() => ref.read(initialConnectionProvider);

  /// 先握手再保存：不兼容或令牌无效时抛出，不留下半截配对。
  Future<void> pair(HubConnection connection) async {
    final client = HubClient(connection);
    try {
      await client.checkMeta();
    } finally {
      client.close();
    }
    await _change(() async {
      await ref.read(pairingStoreProvider).save(connection);
      state = connection;
    });
    if (Firebase.apps.isNotEmpty) {
      try { await FirebaseMessaging.instance.requestPermission(); } catch (_) {}
    }
  }

  Future<void> disconnect() {
    final connection = state;
    if (connection == null) return Future.value();
    return _change(() async {
      // 同一旧 hub 的多个 401 共用一次清理，迟到的清理不能注销新设备。
      if (!identical(connection, state)) return;
      final client = HubClient(connection);
      try {
        await client.postJson('/api/app/push-token', const PushTokenRequest(null).toJson()).timeout(const Duration(seconds: 3));
        await client.postJson('/api/app/presence', const PresenceRequest(false).toJson()).timeout(const Duration(seconds: 3));
      } catch (_) { /* Server revocation also clears tokens; offline unpair stops local delivery below. */ }
      finally { client.close(); }
      if (Firebase.apps.isNotEmpty) {
        try { await FirebaseMessaging.instance.deleteToken().timeout(const Duration(seconds: 3)); } catch (_) {}
      }
      await ref.read(pairingStoreProvider).clear();
      state = null;
    });
  }
}

final hubConnectionProvider = NotifierProvider<HubConnectionNotifier, HubConnection?>(HubConnectionNotifier.new);

class AppForeground extends Notifier<bool> {
  @override
  bool build() => true;
  void set(bool value) => state = value;

  // Notification shade / system permission sheets are inactive, still foreground.
  void lifecycle(AppLifecycleState lifecycle) {
    switch (lifecycle) {
      case AppLifecycleState.resumed:
        set(true);
      case AppLifecycleState.inactive:
        break;
      case AppLifecycleState.paused:
      case AppLifecycleState.hidden:
      case AppLifecycleState.detached:
        set(false);
    }
  }
}
final appForegroundProvider = NotifierProvider<AppForeground, bool>(AppForeground.new);

final feedRepositoryProvider = Provider<FeedRepository>((ref) {
  if (demoMode) {
    final repo = ThreadDemoRepository();
    ref.onDispose(repo.dispose);
    return repo;
  }
  final connection = ref.watch(hubConnectionProvider);
  if (connection == null) throw StateError('not paired');
  final client = HubClient(connection);
  ref.onDispose(client.close);
  return HubFeedRepository(client);
});
