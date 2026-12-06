import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:xuanwu_mobile/contract/app_contract.dart';
import 'package:xuanwu_mobile/data/feed_repository.dart';

import 'fixtures/thread_screen_harness.dart';

class _DeliveryRepo extends DemoFeedRepository implements DeliveryHidingRepository {
  _DeliveryRepo(this.item)
    : super(
        page: FeedPage(items: [item], status: AppStatus.empty),
      );
  final FeedItem item;
  final updates = StreamController<StreamEvent>.broadcast();
  final hidden = <AppCard>[];
  final seen = <Decision>[];
  final read = <int>[];
  bool fail = false;
  @override
  Stream<StreamEvent> events() => updates.stream;
  @override
  Future<void> hideDelivery(AppCard card) async {
    hidden.add(card);
    if (fail) throw StateError('offline');
  }

  @override
  Future<void> decide(AppCard card, CardDecisionRequest request) async => seen.add(request.decision);
  @override
  Future<void> markBriefRead(int briefId) async => read.add(briefId);
}

final _page = FeedPage.fromJson(
  jsonDecode(File('contract/fixtures/delivered_group_page.json').readAsStringSync()) as Json,
);
final _delivery = _page.items.whereType<CardItem>().first;
Future<void> _swipe(WidgetTester tester, String itemId, {bool right = false}) async {
  await tester.drag(find.byKey(ValueKey('dismiss-$itemId')), Offset(right ? 300 : -300, 0));
  await tester.pumpAndSettle();
}

void main() {
  testWidgets('左右划走都先隐藏；撤销保持原条目，过期只收起一次', (tester) async {
    final repo = _DeliveryRepo(_delivery);
    addTearDown(repo.updates.close);
    await pumpThread(tester, repo);
    await tester.tap(find.text(_delivery.card.headline));
    await tester.pumpAndSettle();
    expect(find.text('看运行详情'), findsOneWidget);
    await _swipe(tester, _delivery.id);
    expect(find.text(_delivery.card.headline), findsNothing);
    expect(repo.hidden, isEmpty);
    await tester.tap(find.text('撤销'));
    await tester.pumpAndSettle();
    await tester.pump(const Duration(seconds: 4));
    expect(repo.hidden, isEmpty);
    expect(find.text(_delivery.card.headline), findsOneWidget);
    await _swipe(tester, _delivery.id, right: true);
    await tester.pump(const Duration(seconds: 4));
    await tester.pumpAndSettle();
    expect(repo.hidden.single.id, _delivery.card.id);
    expect(find.text(_delivery.card.headline), findsNothing);
    expect(find.text('撤销'), findsNothing);
  });

  testWidgets('撤销窗口内出现新版时保留新版，失败后恢复原行', (tester) async {
    final repo = _DeliveryRepo(_delivery)..fail = true;
    addTearDown(repo.updates.close);
    await pumpThread(tester, repo);
    await _swipe(tester, _delivery.id);
    final updated = AppCard.fromJson({
      ..._delivery.card.toJson(),
      'headline': '新版交付',
      'hide_delivery_revision': 2,
    });
    repo.updates.add(FeedUpsert(CardItem(id: _delivery.id, at: _delivery.at, card: updated)));
    await tester.pumpAndSettle();
    await tester.pump(const Duration(seconds: 4));
    expect(repo.hidden, isEmpty);
    expect(find.text('新版交付'), findsOneWidget);
    await _swipe(tester, _delivery.id);
    await tester.pump(const Duration(seconds: 4));
    await tester.pumpAndSettle();
    expect(find.text('新版交付'), findsOneWidget);
    expect(find.textContaining('收起失败'), findsOneWidget);
    repo.fail = false;
    await _swipe(tester, _delivery.id);
    await tester.pump(const Duration(seconds: 4));
    await tester.pumpAndSettle();
    expect(find.textContaining('收起失败'), findsNothing);
    expect(find.text('新版交付'), findsNothing);
  });

  for (final session in [true, false]) {
    testWidgets(session ? '提问会话只标已读，隐藏分支和机器名' : '简报划走调用已读', (tester) async {
      final item = session
          ? CardItem(
              id: 'session',
              at: _delivery.at,
              card: AppCard.fromJson({
                ..._delivery.card.toJson(),
                'id': 'agent_session:demo:1',
                'kind': 'decide',
                'tone': 'wait',
                'subject_ref': {'type': 'agent_session', 'id': '1'},
                'headline': '会话提问',
                'body': '需要我继续吗？',
                'source': '图片服务 · feature/private · test.local',
                'secondary': [
                  {'decision': 'approve', 'label': '先不看'},
                ],
                'hide_delivery_revision': null,
              }),
            )
          : BriefItem(
              id: 'brief',
              at: _delivery.at,
              briefId: 7,
              kind: BriefKind.manual,
              body: '这是一份简报',
              readAt: '',
            );
      final repo = _DeliveryRepo(item);
      addTearDown(repo.updates.close);
      await pumpThread(tester, repo);
      if (session) {
        expect(find.text('会话提问'), findsOneWidget);
        expect(find.textContaining('test.local'), findsNothing);
      }
      await _swipe(tester, item.id);
      await tester.pump(const Duration(seconds: 4));
      await tester.pumpAndSettle();
      expect(repo.seen, session ? [Decision.approve] : []);
      expect(repo.read, session ? [] : [7]);
    });
  }
}
