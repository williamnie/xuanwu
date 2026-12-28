import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_riverpod/misc.dart' show Override;
import 'package:flutter_test/flutter_test.dart';
import 'package:xuanwu_mobile/app/providers.dart';
import 'package:xuanwu_mobile/data/feed_repository.dart';
import 'package:xuanwu_mobile/data/thread_demo_repository.dart';
import 'package:xuanwu_mobile/design/theme.dart';
import 'package:xuanwu_mobile/features/thread/thread_screen.dart';
import 'package:xuanwu_mobile/design/widgets.dart';
import 'package:xuanwu_mobile/state/voice_state.dart';

class SilentVoice extends VoiceController {
  @override
  VoiceState build() => const VoiceState(supported: false);
}

Future<void> pumpThread(
  WidgetTester tester,
  FeedRepository repo, {
  Brightness brightness = Brightness.light,
  Size size = const Size(390, 844),
  List<Override> overrides = const [],
  RouterConfig<Object>? router,
}) async {
  tester.view
    ..devicePixelRatio = 1
    ..physicalSize = size;
  addTearDown(tester.view.reset);
  if (repo is ThreadDemoRepository) addTearDown(repo.dispose);
  await tester.pumpWidget(
    ProviderScope(
      overrides: [feedRepositoryProvider.overrideWithValue(repo), ...overrides],
      child: router != null
          ? MaterialApp.router(debugShowCheckedModeBanner: false, theme: buildXwTheme(brightness), routerConfig: router)
          : MaterialApp(
              debugShowCheckedModeBanner: false,
              theme: buildXwTheme(brightness),
              home: const ThreadScreen(),
            ),
    ),
  );
  await tester.pumpAndSettle();
}

Future<void> speakToXuanwu(WidgetTester tester, String message) async {
  final field = find.descendant(
    of: find.byType(XwComposer),
    matching: find.byType(TextField),
  );
  await tester.enterText(field, message);
  await tester.pump();
  await tester.tap(find.byTooltip('发送'));
  await tester.pumpAndSettle();
}

Future<void> shortenDraft(WidgetTester tester) async {
  final zhou = find.byKey(const ValueKey('stream-decide-zhou'));
  final edit = zhou.evaluate().isNotEmpty
      ? find.descendant(of: zhou, matching: find.text('改一下'))
      : find.text('改一下').first;
  await tester.ensureVisible(edit);
  await tester.tap(edit);
  await tester.pumpAndSettle();
  await speakToXuanwu(tester, '只问订单号');
}
