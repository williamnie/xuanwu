import 'dart:async';

import 'package:flutter/widgets.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:xuanwu_mobile/contract/app_contract.dart';
import 'package:xuanwu_mobile/l10n/l10n.dart';

import 'fixtures/countdown_feed.dart';
import 'fixtures/thread_screen_harness.dart';

class _Device extends CountdownFeed {
  final updates = StreamController<StreamEvent>.broadcast();

  @override
  Stream<StreamEvent> events() => updates.stream;

  @override
  Future<FeedPage> load() async => FeedPage(
    status: AppStatus.fromJson({'waiting': 1, 'running': 0, 'language': 'en-US'}),
    items: [CountdownFeed.item(DateTime.now().add(const Duration(seconds: 30)).toUtc().toIso8601String())],
  );

  void switchTo(String? language) {
    updates.add(StreamEvent.fromJson({
      'type': 'status',
      'status': {'waiting': 1, 'running': 0, 'language': ?language},
    }));
  }
}

void main() {
  testWidgets('英文握手后同时有确认卡和倒计时，390 宽的顶栏能放下', (tester) async {
    FlutterSecureStorage.setMockInitialValues({});
    appLanguage.value = 'en-US';
    addTearDown(() => appLanguage.value = 'zh-CN');
    await pumpThread(tester, EnglishCountdownFeed());
    expect(find.text('Xuanwu'), findsWidgets);
    expect(find.byKey(const ValueKey('header-pending-pill')), findsOneWidget);
    expect(tester.takeException(), isNull);
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets('手机首屏和开着时都跟网页语言，旧中心不带语言时保持当前选择', (tester) async {
    FlutterSecureStorage.setMockInitialValues({});
    appLanguage.value = 'zh-CN';
    final device = _Device();
    addTearDown(() async {
      await device.updates.close();
      appLanguage.value = 'zh-CN';
    });
    await pumpThread(tester, device);
    expect(appLanguage.value, 'en-US');
    for (final language in [null, 'zh-CN', 'en-US']) {
      device.switchTo(language);
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 300));
      final en = language != 'zh-CN';
      expect(appLanguage.value, en ? 'en-US' : 'zh-CN');
      expect(find.text(en ? 'Cancel' : '取消'), findsOneWidget);
      expect(find.textContaining(en ? 'Starts in ' : '秒后开始'), findsOneWidget);
      expect(find.text('发给 小雨：我晚到十分钟'), findsOneWidget);
    }
    expect(device.shown, ['A1']);
    await tester.pumpWidget(const SizedBox());
  });
}
