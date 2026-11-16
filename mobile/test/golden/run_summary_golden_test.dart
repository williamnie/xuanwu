@Tags(['golden'])
library;

import 'dart:convert';
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:xuanwu_mobile/contract/app_contract.dart';
import 'package:xuanwu_mobile/contract/run_contract.dart';
import 'package:xuanwu_mobile/data/run_repository.dart';
import 'package:xuanwu_mobile/design/theme.dart';
import 'package:xuanwu_mobile/features/run/run_page.dart';
import 'package:xuanwu_mobile/state/run_state.dart';

import 'golden_fonts.dart';

void main() {
  final cjk = goldenCjkFont();
  setUpAll(() => loadGoldenFonts(cjk));
  for (final brightness in [Brightness.dark, Brightness.light]) {
    final name = brightness == Brightness.dark ? 'night' : 'day';
    testWidgets('completed Codex turn summary ($name)', (tester) async {
      tester.view
        ..physicalSize = const Size(390, 844)
        ..devicePixelRatio = 1;
      addTearDown(tester.view.reset);
      final json = jsonDecode(
        File('contract/fixtures/run_timeline.json').readAsStringSync(),
      ) as Json;
      final events = jsonDecode(
        File('contract/fixtures/run_events.json').readAsStringSync(),
      ) as List;
      json['entries'] = [events[1]['entry']];
      json['active'] = false;
      json['closed'] = true;
      json['status'] = 'succeeded';
      final run = RunTimeline.fromJson(json);
      await tester.pumpWidget(
        ProviderScope(
          overrides: [
            runRepositoryProvider.overrideWithValue(
              DemoRunRepository(timeline: run),
            ),
          ],
          child: MaterialApp(
            theme: buildXwTheme(brightness),
            debugShowCheckedModeBanner: false,
            home: const RunPage(runId: 'demo'),
          ),
        ),
      );
      await tester.pumpAndSettle();
      await expectLater(
        find.byType(RunPage),
        matchesGoldenFile('goldens/15-run-summary-$name.png'),
      );
      await tester.tap(find.text('看完整过程'));
      await tester.pumpAndSettle();
      await expectLater(find.byType(RunPage), matchesGoldenFile('goldens/15-run-detail-unavailable-$name.png'));
    }, skip: cjk == null);
  }
}
