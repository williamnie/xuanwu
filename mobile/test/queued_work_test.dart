import 'dart:convert';
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:xuanwu_mobile/contract/app_contract.dart';
import 'package:xuanwu_mobile/data/feed_repository.dart';
import 'package:xuanwu_mobile/design/widgets.dart';
import 'package:xuanwu_mobile/state/feed_state.dart';

import 'fixtures/thread_screen_harness.dart';

FeedPage queuedPage() => FeedPage.fromJson(
  jsonDecode(File('contract/fixtures/queued_page.json').readAsStringSync())
      as Json,
);

void main() {
  test('queued status round trips and legacy status stays unchanged', () {
    final json = {'waiting': 0, 'running': 1, 'queued': 3};
    expect(AppStatus.fromJson(json).toJson(), json);
    expect(AppStatus.fromJson({'waiting': 0, 'running': 1}).toJson(), {
      'waiting': 0,
      'running': 1,
    });
  });
  test('running filter puts live work ahead of queued work', () {
    final page = queuedPage();
    final state = FeedState(
      items: page.items,
      status: page.status,
      filter: FeedFilter.running,
    );
    expect(state.visible.map((item) => item.id), [
      'queue-3',
      'queue-0',
      'queue-1',
      'queue-2',
    ]);
  });
  for (final brightness in Brightness.values) {
    testWidgets('queued header and directory at 320px $brightness', (
      tester,
    ) async {
      await pumpThread(
        tester,
        DemoFeedRepository(page: queuedPage()),
        brightness: brightness,
        size: const Size(320, 700),
      );
      final header = find.text('0 件等你 · 1 个在跑 · 3 个排队');
      expect(header, findsOneWidget);
      expect(find.textContaining('排队中'), findsNWidgets(3));
      expect(
        tester.getTopLeft(find.text('执行任务')).dy,
        lessThan(tester.getTopLeft(find.text('排队任务 1')).dy),
      );
      await tester.tap(header);
      await tester.pumpAndSettle();
      expect(
        tester.getTopLeft(find.text('执行任务').last).dy,
        lessThan(tester.getTopLeft(find.text('排队任务 1').last).dy),
      );
      expect(tester.takeException(), isNull);
    });
  }
  for (final queued in [null, 0]) {
    testWidgets('zero or missing queued keeps header $queued', (tester) async {
      final page = queuedPage();
      await pumpThread(
        tester,
        DemoFeedRepository(
          page: FeedPage(
            items: [page.items.last],
            status: AppStatus.fromJson({
              'waiting': 0,
              'running': 1,
              'queued': ?queued,
            }),
          ),
        ),
      );
      expect(find.text('0 件等你 · 1 个在跑'), findsOneWidget);
    });
  }
}
