import 'package:flutter/widgets.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import 'app/app.dart';
import 'app/providers.dart';
import 'data/pairing.dart';

Future<void> main() async {
  WidgetsFlutterBinding.ensureInitialized();
  final connection = demoMode ? null : await PairingStore().read();
  runApp(ProviderScope(
    overrides: [initialConnectionProvider.overrideWithValue(connection)],
    child: const XuanwuApp(),
  ));
}
