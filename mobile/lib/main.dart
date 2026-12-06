import 'package:firebase_messaging/firebase_messaging.dart';
import 'state/draft_notification.dart';
import 'state/push_state.dart';
import 'state/theme_mode_state.dart';
import 'package:flutter/widgets.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import 'app/app.dart';
import 'app/providers.dart';
import 'data/pairing.dart';
import 'l10n/l10n.dart';

Future<void> main() async {
  WidgetsFlutterBinding.ensureInitialized();
  final pushAvailable = await initializePush();
  if (pushAvailable) {
    FirebaseMessaging.onBackgroundMessage(firebaseMessagingBackgroundHandler);
  }
  final connection = demoMode ? null : await PairingStore().read();
  final themeMode = await readThemeMode();
  await loadAppLanguage();
  runApp(ProviderScope(
    overrides: [
      pushAvailableProvider.overrideWithValue(pushAvailable),
      initialConnectionProvider.overrideWithValue(connection),
      initialThemeModeProvider.overrideWithValue(themeMode),
    ],
    child: const XuanwuApp(),
  ));
}
