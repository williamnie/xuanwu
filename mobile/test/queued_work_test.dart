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
      // 0-Tab 单信息流中，0 待定时顶栏收起为极淡清单图标，点开进入事项抽屉可看在推进/排队任务。
      final quietList = find.byKey(const ValueKey('header-quiet-matters'));
      expect(quietList, findsOneWidget);
      expect(find.textContaining('排队中'), findsNWidgets(3));
      await tester.tap(quietList);
      await tester.pump(const Duration(milliseconds: 400));
      expect(find.text('执行任务'), findsWidgets);
      expect(find.text('排队任务 1'), findsWidgets);
      expect(tester.takeException(), isNull);
    });
  }
  for (final queued in [null, 0]) {
    testWidgets('zero or missing queued keeps quiet header $queued', (tester) async {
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
      expect(find.byKey(const ValueKey('header-quiet-matters')), findsOneWidget);
    });
  }
}
