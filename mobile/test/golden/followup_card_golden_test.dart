@Tags(['golden'])
library;

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:xuanwu_mobile/contract/app_contract.dart';
import 'package:xuanwu_mobile/design/theme.dart';
import 'package:xuanwu_mobile/design/tokens.g.dart';
import 'package:xuanwu_mobile/features/feed/card_view.dart';

import 'golden_fonts.dart';

void main() {
  final cjk = goldenCjkFont();
  setUpAll(() => loadGoldenFonts(cjk));
  final card = AppCard.fromJson({
    'schema': 'app.card.v1',
    'id': 'T7',
    'kind': 'running',
    'tone': 'wait',
    'intent': 'followup',
    'label': '在跟进',
    'subject_ref': {'type': 'work', 'id': 'T7'},
    'headline': '接口说明等确认',
    'source': '后端群',
    'body': '时间单位已确定，还差数量上限。',
    'facts': [
      {'label': '下次看', 'value': '周四 10:00'},
      {'label': '最晚报告', 'value': '周四 16:00'},
    ],
    'risk': 'low',
    'primary': {'label': '现在看一眼', 'decision': 'approve'},
    'secondary': [
      {'label': '停下', 'decision': 'reject'},
    ],
    'updated_at': '2027-03-08T10:00:00Z',
  });
  for (final brightness in Brightness.values) {
    final theme = brightness == Brightness.dark ? 'night' : 'day';
    testWidgets('45 followup card $theme', (tester) async {
      tester.view.devicePixelRatio = 1;
      tester.view.physicalSize = const Size(360, 740);
      addTearDown(tester.view.resetPhysicalSize);
      addTearDown(tester.view.resetDevicePixelRatio);
      String? picked;
      await tester.pumpWidget(
        MaterialApp(
          debugShowCheckedModeBanner: false,
          theme: buildXwTheme(brightness),
          home: Scaffold(
            body: Padding(
              padding: const EdgeInsets.all(XwSpace.gap),
              child: CardView(
                card: card,
                onDecision: (_, action, {choiceId}) => picked = action.label,
              ),
            ),
          ),
        ),
      );
      await tester.pump();
      expect(find.text('时间单位已确定，还差数量上限。'), findsOneWidget);
      await tester.tap(find.text('现在看一眼'));
      expect(picked, '现在看一眼');
      await tester.tap(find.text('停下'));
      expect(picked, '停下');
      await expectLater(
        find.byType(WidgetsApp),
        matchesGoldenFile('goldens/45-followup-card-$theme.png'),
      );
    }, skip: cjk == null);
  }
}
