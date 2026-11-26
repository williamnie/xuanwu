import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:xuanwu_mobile/app/providers.dart';
import 'package:xuanwu_mobile/contract/app_contract.dart';
import 'package:xuanwu_mobile/data/hub_client.dart';
import 'package:xuanwu_mobile/design/theme.dart';
import 'package:xuanwu_mobile/features/me/me_page.dart';
import 'package:xuanwu_mobile/state/push_state.dart';

void main() {
  test('foreground messages sent before this engine started are replays', () {
    final started = DateTime.utc(2026, 11, 25, 12);
    expect(isReplayedForegroundMessage(started.subtract(const Duration(minutes: 5)), started), isTrue);
    expect(isReplayedForegroundMessage(started.add(const Duration(seconds: 1)), started), isFalse);
    expect(isReplayedForegroundMessage(null, started), isFalse);
  });

  for (final result in ['OK', 'NOT_CONFIGURED', 'AUTH_ERROR', 'UNAVAILABLE', 'UNREGISTERED']) {
    testWidgets(
      'self-test shows readable $result outcome and prevents duplicates',
      (tester) async {
        tester.view
          ..physicalSize = const Size(320, 640)
          ..devicePixelRatio = 1;
        addTearDown(tester.view.reset);
        final completer = Completer<PushTestResult>();
        var calls = 0;
        await tester.pumpWidget(
          ProviderScope(
            overrides: [
              initialConnectionProvider.overrideWithValue(
                HubConnection(
                  baseUrl: Uri.parse('http://hub.test'),
                  token: 'test',
                ),
              ),
              pushTestRequestProvider.overrideWithValue(() {
                calls++;
                return completer.future;
              }),
            ],
            child: MaterialApp(
              theme: buildXwTheme(Brightness.light),
              home: const MePage(),
            ),
          ),
        );
        await tester.pumpAndSettle();
        await tester.ensureVisible(find.text('发一条测试通知'));
        await tester.tap(find.text('发一条测试通知'));
        await tester.pump();
        expect(find.text('正在发送测试通知…'), findsOneWidget);
        final button = tester.widget<TextButton>(
          find.ancestor(
            of: find.text('正在发送测试通知…'),
            matching: find.byType(TextButton),
          ),
        );
        expect(button.onPressed, isNull);
        completer.complete(PushTestResult(result));
        await tester.pumpAndSettle();
        expect(find.text(PushTestResult(result).label), findsOneWidget);
        expect(calls, 1);
        expect(tester.takeException(), isNull);
        if (result == 'OK') {
          final container = ProviderScope.containerOf(
            tester.element(find.byType(MePage)),
          );
          container.read(pushTestReceiptProvider.notifier).received();
          await tester.pump();
          expect(find.text('这台手机已收到测试通知'), findsOneWidget);
          expect(find.text(PushTestResult(result).label), findsNothing);
        }
      },
    );
  }
}
