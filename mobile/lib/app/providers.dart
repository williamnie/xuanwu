import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../data/feed_repository.dart';
import '../data/hub_client.dart';
import '../data/pairing.dart';

/// `--dart-define=XUANWU_DEMO=true`：不配对、不连网络，用 contract/fixtures 的演示数据。
const bool demoMode = bool.fromEnvironment('XUANWU_DEMO');

final pairingStoreProvider = Provider<PairingStore>((ref) => PairingStore());

/// 启动时从安全存储读出的配对信息，由 main() 覆盖。
final initialConnectionProvider = Provider<HubConnection?>((ref) => null);

class HubConnectionNotifier extends Notifier<HubConnection?> {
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
    await ref.read(pairingStoreProvider).save(connection);
    state = connection;
  }

  Future<void> disconnect() async {
    await ref.read(pairingStoreProvider).clear();
    state = null;
  }
}

final hubConnectionProvider = NotifierProvider<HubConnectionNotifier, HubConnection?>(HubConnectionNotifier.new);

final feedRepositoryProvider = Provider<FeedRepository>((ref) {
  if (demoMode) return DemoFeedRepository();
  final connection = ref.watch(hubConnectionProvider);
  if (connection == null) throw StateError('not paired');
  final client = HubClient(connection);
  ref.onDispose(client.close);
  return HubFeedRepository(client);
});
