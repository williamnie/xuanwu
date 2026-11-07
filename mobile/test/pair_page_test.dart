import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';
import 'package:xuanwu_mobile/app/providers.dart';
import 'package:xuanwu_mobile/data/hub_client.dart';
import 'package:xuanwu_mobile/data/pairing.dart';
import 'package:xuanwu_mobile/design/theme.dart';
import 'package:xuanwu_mobile/features/pairing/pair_page.dart';

class AcceptedConnection extends HubConnectionNotifier {
  HubConnection? received;
  @override
  Future<void> pair(HubConnection connection) async { received = connection; state = connection; }
}

void main() {
  testWidgets('scanner callback uses the parsed pairing path', (tester) async {
    final connection = AcceptedConnection();
    final router = GoRouter(initialLocation: '/pair', routes: [
      GoRoute(path: '/', builder: (_, _) => const Scaffold(body: Text('已连接'))),
      GoRoute(path: '/pair', builder: (_, _) => PairPage(scannerBuilder: (onScan) => TextButton(
        onPressed: () => onScan('xuanwu://pair?hub=https%3A%2F%2Fhub.ts.net&token=fixture'), child: const Text('模拟扫码'),
      ))),
    ]);
    addTearDown(router.dispose);
    await tester.pumpWidget(ProviderScope(overrides: [hubConnectionProvider.overrideWith(() => connection)],
      child: MaterialApp.router(theme: buildXwTheme(Brightness.dark), routerConfig: router)));
    await tester.pumpAndSettle();
    await tester.tap(find.text('模拟扫码'));
    await tester.pumpAndSettle();
    expect(connection.received?.baseUrl.host, 'hub.ts.net');
    expect(find.text('已连接'), findsOneWidget);
  });

  test('pairing store round trips and clears both fields', () async {
    FlutterSecureStorage.setMockInitialValues({});
    final store = PairingStore();
    final connection = HubConnection(baseUrl: Uri.parse('https://hub.ts.net'), token: 'fixture');
    await store.save(connection);
    expect((await store.read())?.token, 'fixture');
    await store.clear();
    expect(await store.read(), isNull);
  });
}
