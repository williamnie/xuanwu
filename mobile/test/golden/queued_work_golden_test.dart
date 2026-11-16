@Tags(['golden'])
library;

import 'dart:convert';
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:xuanwu_mobile/contract/app_contract.dart';
import 'package:xuanwu_mobile/data/feed_repository.dart';

import '../fixtures/thread_screen_harness.dart';
import 'golden_fonts.dart';

void main() {
  final cjk = goldenCjkFont();
  setUpAll(() => loadGoldenFonts(cjk));
  for (final brightness in Brightness.values) {
    final theme = brightness == Brightness.dark ? 'night' : 'day';
    testWidgets('queued work in header and feed ($theme)', (tester) async {
      final page = FeedPage.fromJson(
        jsonDecode(
          File('contract/fixtures/queued_page.json').readAsStringSync(),
        ) as Json,
      );
      await pumpThread(
        tester,
        DemoFeedRepository(page: page),
        brightness: brightness,
      );
      expect(find.text('0 件等你 · 1 个在跑 · 3 个排队'), findsOneWidget);
      await expectLater(
        find.byType(MaterialApp),
        matchesGoldenFile('goldens/29-queued-work-$theme.png'),
      );
    }, skip: cjk == null);
  }
}
