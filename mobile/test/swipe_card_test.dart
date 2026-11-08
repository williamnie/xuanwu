import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:xuanwu_mobile/contract/app_contract.dart';
import 'package:xuanwu_mobile/design/theme.dart';
import 'package:xuanwu_mobile/design/tokens.g.dart';
import 'package:xuanwu_mobile/features/feed/swipe_card.dart';

const _primary = CardAction(label: '发送', decision: Decision.approve);
const _reject = CardAction(label: '不回', decision: Decision.reject);
const _body = ValueKey('card-body');

Future<void> _pump(
  WidgetTester tester, {
  required SwipeDecisionCallback onDecision,
  CardAction? primary = _primary,
  CardAction? reject = _reject,
  bool enabled = true,
  bool reduced = false,
  Brightness brightness = Brightness.light,
  VoidCallback? onTap,
}) async {
  addTearDown(() => tester.pumpWidget(const SizedBox()));
  await tester.pumpWidget(
    MaterialApp(
      theme: buildXwTheme(brightness),
      home: MediaQuery(
        data: MediaQueryData(
          size: const Size(800, 600),
          disableAnimations: reduced,
        ),
        child: Scaffold(
          body: Center(
            child: SizedBox(
              width: 300,
              child: SwipeCard(
                primary: primary,
                reject: reject,
                enabled: enabled,
                onDecision: onDecision,
                child: Container(
                  key: _body,
                  height: 200,
                  color: buildXwTheme(brightness).scaffoldBackgroundColor,
                  child: Center(
                    child: TextButton(
                      onPressed: onTap,
                      child: const Text('卡片按钮'),
                    ),
                  ),
                ),
              ),
            ),
          ),
        ),
      ),
    ),
  );
  await tester.pumpAndSettle();
}

Future<void> _slowDrag(WidgetTester tester, double distance) async {
  await tester.timedDrag(
    find.byKey(_body),
    Offset(distance, 0),
    const Duration(seconds: 1),
  );
}

void main() {
  testWidgets('empty reject label falls back to 不用', (tester) async {
    await _pump(
      tester,
      reject: const CardAction(label: '', decision: Decision.reject),
      onDecision: (_, _) async => false,
    );
    final gesture = await tester.startGesture(
      tester.getCenter(find.byKey(_body)),
    );
    await gesture.moveBy(const Offset(-20, 0));
    await gesture.moveBy(const Offset(-100, 0));
    await tester.pump();
    expect(find.text('不用'), findsOneWidget);
    await gesture.cancel();
    await tester.pumpAndSettle();
  });
  testWidgets(
    'successful swipe restores after six seconds if SSE never removes card',
    (tester) async {
      var calls = 0;
      await _pump(
        tester,
        onDecision: (_, dismiss) async {
          await dismiss();
          calls++;
          return true;
        },
      );
      final origin = tester.getTopLeft(find.byKey(_body));
      await _slowDrag(tester, 150);
      await tester.pumpAndSettle();
      expect(calls, 1);
      expect(tester.getTopLeft(find.byKey(_body)).dx, greaterThan(800));
      await tester.pump(const Duration(seconds: 5));
      expect(tester.getTopLeft(find.byKey(_body)).dx, greaterThan(800));
      await tester.pump(const Duration(seconds: 1));
      await tester.pumpAndSettle();
      expect(tester.getTopLeft(find.byKey(_body)), origin);
      await _slowDrag(tester, 150);
      await tester.pumpAndSettle();
      expect(calls, 2);
    },
  );

  testWidgets('right distance threshold flies out before submitting primary', (
    tester,
  ) async {
    final decisions = <CardAction>[];
    await _pump(
      tester,
      onDecision: (action, dismiss) async {
        expect(tester.getTopLeft(find.byKey(_body)).dx, greaterThan(250));
        await dismiss();
        expect(tester.getTopLeft(find.byKey(_body)).dx, greaterThan(800));
        decisions.add(action);
        return true;
      },
    );
    await _slowDrag(tester, 150);
    expect(decisions, isEmpty);
    await tester.pumpAndSettle();
    expect(decisions, [_primary]);
  });

  testWidgets(
    'short slow drag follows finger then springs home without submitting',
    (tester) async {
      var calls = 0;
      await _pump(
        tester,
        onDecision: (_, _) async {
          calls++;
          return true;
        },
      );
      final origin = tester.getTopLeft(find.byKey(_body));
      final gesture = await tester.startGesture(
        tester.getCenter(find.byKey(_body)),
      );
      await gesture.moveBy(const Offset(20, 0));
      await tester.pump();
      await gesture.moveBy(const Offset(45, 0));
      await tester.pump();
      expect(tester.getTopLeft(find.byKey(_body)).dx, greaterThan(origin.dx));
      await tester.pump(const Duration(milliseconds: 200));
      await gesture.up();
      await tester.pumpAndSettle();
      expect(calls, 0);
      expect(tester.getTopLeft(find.byKey(_body)), origin);
    },
  );

  testWidgets('fast short flick triggers primary', (tester) async {
    var calls = 0;
    await _pump(
      tester,
      onDecision: (_, dismiss) async {
        await dismiss();
        calls++;
        return true;
      },
    );
    await tester.fling(find.byKey(_body), const Offset(65, 0), 1500);
    await tester.pumpAndSettle();
    expect(calls, 1);
  });

  testWidgets(
    'left without reject is damped, has no stamp and cannot trigger',
    (tester) async {
      var calls = 0;
      await _pump(
        tester,
        reject: null,
        onDecision: (_, _) async {
          calls++;
          return true;
        },
      );
      final origin = tester.getTopLeft(find.byKey(_body));
      final gesture = await tester.startGesture(
        tester.getCenter(find.byKey(_body)),
      );
      await gesture.moveBy(const Offset(-20, 0));
      await tester.pump();
      await gesture.moveBy(const Offset(-140, 0));
      await tester.pump();
      expect(
        (tester.getTopLeft(find.byKey(_body)).dx - origin.dx).abs(),
        lessThan(60),
      );
      expect(find.text('不回'), findsNothing);
      await gesture.up();
      await tester.pumpAndSettle();
      expect(calls, 0);
      expect(tester.getTopLeft(find.byKey(_body)), origin);
    },
  );

  for (final throws in [false, true]) {
    testWidgets(
      'failed decision restores card and enables retry (throws=$throws)',
      (tester) async {
        var calls = 0;
        await _pump(
          tester,
          onDecision: (_, dismiss) async {
            await dismiss();
            calls++;
            if (throws) throw StateError('request failed');
            return false;
          },
        );
        final origin = tester.getTopLeft(find.byKey(_body));
        for (var attempt = 0; attempt < 2; attempt++) {
          await _slowDrag(tester, 150);
          await tester.pumpAndSettle();
          expect(calls, attempt + 1);
          expect(tester.getTopLeft(find.byKey(_body)), origin);
        }
      },
    );
  }

  testWidgets(
    'left rejection returns home before confirmation and cancellation keeps card',
    (tester) async {
      var calls = 0;
      late Offset origin;
      await _pump(
        tester,
        onDecision: (action, _) async {
          calls++;
          expect(action, _reject);
          expect(tester.getTopLeft(find.byKey(_body)), origin);
          return false;
        },
      );
      origin = tester.getTopLeft(find.byKey(_body));
      await _slowDrag(tester, -150);
      await tester.pumpAndSettle();
      expect(calls, 1);
      expect(tester.getTopLeft(find.byKey(_body)), origin);
    },
  );

  testWidgets(
    'busy disables dragging and internal button taps still work when enabled',
    (tester) async {
      var calls = 0;
      var taps = 0;
      await _pump(
        tester,
        enabled: false,
        onTap: () => taps++,
        onDecision: (_, _) async {
          calls++;
          return true;
        },
      );
      final origin = tester.getTopLeft(find.byKey(_body));
      await _slowDrag(tester, 150);
      await tester.pumpAndSettle();
      expect(calls, 0);
      expect(tester.getTopLeft(find.byKey(_body)), origin);
      await tester.tap(find.text('卡片按钮'));
      expect(taps, 1);
    },
  );

  testWidgets('pending submission ignores duplicate swipes and taps', (
    tester,
  ) async {
    var calls = 0;
    var taps = 0;
    final result = Completer<bool>();
    await _pump(
      tester,
      onTap: () => taps++,
      onDecision: (_, _) {
        calls++;
        return result.future;
      },
    );
    await _slowDrag(tester, 150);
    await tester.pump();
    await tester.drag(find.byType(SwipeCard), const Offset(-150, 0));
    await tester.tap(find.text('卡片按钮'), warnIfMissed: false);
    expect(calls, 1);
    expect(taps, 0);
    result.complete(false);
    await tester.pumpAndSettle();
  });

  testWidgets(
    'reduced motion keeps geometry fixed and only fades on dismissal',
    (tester) async {
      var calls = 0;
      await _pump(
        tester,
        reduced: true,
        onDecision: (_, dismiss) async {
          await dismiss();
          calls++;
          return false;
        },
      );
      final origin = tester.getTopLeft(find.byKey(_body));
      final gesture = await tester.startGesture(
        tester.getCenter(find.byKey(_body)),
      );
      await gesture.moveBy(const Offset(20, 0));
      await gesture.moveBy(const Offset(140, 0));
      await tester.pump();
      expect(tester.getTopLeft(find.byKey(_body)), origin);
      await gesture.up();
      await tester.pump();
      expect(
        tester.widget<AnimatedOpacity>(find.byType(AnimatedOpacity)).opacity,
        0,
      );
      await tester.pumpAndSettle();
      expect(calls, 1);
      expect(tester.getTopLeft(find.byKey(_body)), origin);
      expect(
        tester.widget<AnimatedOpacity>(find.byType(AnimatedOpacity)).opacity,
        1,
      );
    },
  );

  for (final brightness in Brightness.values) {
    testWidgets('direction stamps use readable semantic colors ($brightness)', (
      tester,
    ) async {
      await _pump(
        tester,
        brightness: brightness,
        onDecision: (_, _) async => false,
      );
      final palette = brightness == Brightness.light
          ? XwPalette.day
          : XwPalette.night;
      for (final direction in [1, -1]) {
        final gesture = await tester.startGesture(
          tester.getCenter(find.byKey(_body)),
        );
        await gesture.moveBy(Offset(20.0 * direction, 0));
        await gesture.moveBy(Offset(100.0 * direction, 0));
        await tester.pump();
        final text = tester.widget<Text>(
          find.text(direction > 0 ? '发送' : '不回'),
        );
        final color = direction > 0 ? palette.good : palette.bad;
        expect(text.style?.color, color);
        final luminances = [
          color.computeLuminance(),
          palette.s1.computeLuminance(),
        ]..sort();
        expect(
          (luminances.last + 0.05) / (luminances.first + 0.05),
          greaterThan(4.5),
        );
        await gesture.cancel();
        await tester.pumpAndSettle();
      }
    });
  }
}
