import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:xuanwu_mobile/data/feed_repository.dart';
import 'package:xuanwu_mobile/data/hub_client.dart';
import 'package:xuanwu_mobile/data/pairing.dart';
import 'package:xuanwu_mobile/data/thread_decision_guard.dart';

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  setUp(() => FlutterSecureStorage.setMockInitialValues({}));

  ThreadDecisionGuard connect(HubConnection connection) {
    final client = HubClient(connection);
    addTearDown(client.close);
    return ThreadDecisionGuard.forRepository(HubFeedRepository(client));
  }

  test('已派发的卡片和版本可恢复，确认失败后按原版本解锁', () async {
    final pair = HubConnection(baseUrl: Uri.parse('https://example.test'), token: 'first');
    await PairingStore().save(pair);
    final first = connect(pair);
    await Future.wait([first.reserve('a', 'v1'), first.reserve('b', 'v2')]);
    final restored = connect(pair);
    expect(await restored.restore(), {'a': 'v1', 'b': 'v2'});
    await expectLater(restored.reserve('a', 'v3'), throwsStateError);
    await restored.release('a', 'v3');
    expect((await restored.restore())['a'], 'v1');
    await restored.release('a', 'v1');
    await restored.reserve('a', 'v3');
    expect(await restored.restore(), {'a': 'v3', 'b': 'v2'});
  });

  test('同一 hub 重新配对也不会继承标记或接收旧请求的迟到写入', () async {
    final oldPair = HubConnection(baseUrl: Uri.parse('https://example.test'), token: 'first');
    final newPair = HubConnection(baseUrl: oldPair.baseUrl, token: 'second');
    final store = PairingStore();
    await store.save(oldPair);
    final old = connect(oldPair);
    await old.reserve('a', 'v');
    await store.clear();
    await store.save(newPair);
    final next = connect(newPair);
    expect(await next.restore(), isEmpty);
    await next.reserve('a', 'v');
    await expectLater(old.release('a', 'v'), throwsStateError);
    expect(await next.restore(), {'a': 'v'});
  });

  test('模拟仓库只在同一仓库实例内保留', () async {
    final repo = DemoFeedRepository();
    final guard = ThreadDecisionGuard.forRepository(repo);
    await guard.reserve('a', 'v');
    expect(await ThreadDecisionGuard.forRepository(repo).restore(), {'a': 'v'});
    expect(await ThreadDecisionGuard.forRepository(DemoFeedRepository()).restore(), isEmpty);
  });
}
