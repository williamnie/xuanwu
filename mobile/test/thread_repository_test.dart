import 'dart:async';
import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:xuanwu_mobile/contract/app_contract.dart';
import 'package:xuanwu_mobile/data/feed_repository.dart';
import 'package:xuanwu_mobile/data/hub_client.dart';
import 'package:xuanwu_mobile/data/thread_demo_repository.dart';

void main() {
  group('ThreadDemoRepository', () {
    late ThreadDemoRepository repo;
    setUp(() => repo = ThreadDemoRepository(decisionDelay: Duration.zero));
    tearDown(() => repo.dispose());

    Future<AppCard> card(String id) async {
      return (await repo.inspect()).items.whereType<CardItem>().firstWhere((item) => item.card.id == id).card;
    }

    Future<void> decide(AppCard c, Decision decision, {String? instruction}) => repo.decide(
      c,
      CardDecisionRequest(decision: decision, expectedUpdatedAt: c.updatedAt, instruction: instruction),
    );

    test('改稿只改原卡，撤销核对当前版本', () async {
      final original = await card('zhou');
      final event = repo.events().first;
      await decide(original, Decision.requestChanges, instruction: '只问订单号');
      final edited = await card('zhou');
      expect(((await event as FeedUpsert).item as CardItem).card.updatedAt, edited.updatedAt);
      expect(edited.body, '能贴一条报错的订单号吗？');
      expect(edited.previousBody, original.body);
      expect(edited.updatedAt, isNot(original.updatedAt));
      await expectLater(decide(original, Decision.approve), throwsA(isA<HubRequestFailed>()));
      await decide(edited, Decision.requestChanges, instruction: '请将草稿原样改为：\n${original.body}');
      expect((await card('zhou')).body, original.body);
      expect((await repo.inspect()).status.waiting, 3);
    });

    test('失败不更新快照，超时可以通过只读快照核对', () async {
      final original = await card('zhou');
      repo.inject(ThreadDemoFault.reviseFailed);
      await expectLater(decide(original, Decision.requestChanges, instruction: '精简'), throwsA(isA<HubRequestFailed>()));
      expect((await card('zhou')).body, original.body);
      repo.inject(ThreadDemoFault.sendFailed);
      await expectLater(decide(original, Decision.approve), throwsA(isA<HubRequestFailed>()));
      expect((await repo.inspect()).status.waiting, 3);
      repo.inject(ThreadDemoFault.deliveryUnknown);
      await expectLater(decide(original, Decision.approve), throwsA(isA<TimeoutException>()));
      expect((await repo.inspect()).status.waiting, 2);
      expect((await repo.inspect()).items.whereType<CardItem>().any((item) => item.card.id == 'zhou'), isFalse);
    });

    test('授权仅一次；审批后更新运行卡与计数', () async {
      final permission = await card('perm');
      await expectLater(decide(permission, Decision.approveAlways), throwsA(isA<HubRequestFailed>()));
      final events = repo.events().take(4).toList();
      await decide(permission, Decision.approve);
      expect((await events).map((e) => e.runtimeType), [FeedRemove, FeedUpsert, FeedUpsert, StatusUpdate]);
      final latest = await repo.inspect();
      expect(latest.status.waiting, 2);
      expect(latest.status.running, 2);
      expect((await card('sync')).kind, CardKind.running);
      final delivery = await card('retry-report');
      repo.inject(ThreadDemoFault.sendFailed);
      await expectLater(repo.hideDelivery(delivery), throwsA(isA<HubRequestFailed>()));
      expect((await card('retry-report')).canHideDelivery, isTrue);
      final removal = repo.events().first;
      await repo.hideDelivery(delivery);
      expect(await removal, isA<FeedRemove>());
      await repo.hideDelivery(delivery);
      expect((await repo.load()).items.whereType<CardItem>().any((i) => i.card.id == delivery.id), isFalse);
    });

    test('断线、提问失败和配对失效可独立演示', () async {
      repo.setOnline(false);
      expect(repo.online.value, isFalse);
      await expectLater(repo.say('你好'), throwsA(isA<TimeoutException>()));
      repo.setOnline(true);
      repo.inject(ThreadDemoFault.questionFailed);
      expect(repo.checkQuestion, throwsA(isA<HubRequestFailed>()));
      expect(repo.checkQuestion, returnsNormally);
      repo.inject(ThreadDemoFault.unauthorized);
      await expectLater(repo.load(), throwsA(isA<HubUnauthorized>()));
      expect((await repo.load()).status.waiting, 3);
    });
  });

  test('手机收起交付请求只携带指定交付、修订号与卡片版本', () async {
    final client = HubClient(
      HubConnection(baseUrl: Uri.parse('http://hub.test'), token: 'device'),
      client: MockClient((request) async {
        expect(request.method, 'POST');
        expect(request.url.pathSegments, ['api', 'app', 'cards', 'work:test/一', 'hide']);
        expect(jsonDecode(request.body), {
          'handoff_id': 'handoff:test', 'expected_revision': 2, 'expected_updated_at': '2026-11-09T14:00:00Z',
        });
        return http.Response('{"ok":true}', 200);
      }),
    );
    addTearDown(client.close);
    const card = AppCard(
      id: 'work:test/一', kind: CardKind.delivered, tone: CardTone.done, label: '已交付',
      subject: SubjectRef(type: SubjectType.handoff, id: 'handoff:test'), headline: '原文',
      body: '不上传正文', risk: Risk.low, secondary: [], hideDeliveryRevision: 2,
      updatedAt: '2026-11-09T14:00:00Z',
    );
    final FeedRepository repo = HubFeedRepository(client);
    await repo.hideDelivery(card);
    final legacy = AppCard.fromJson(card.toJson()..remove('hide_delivery_revision'));
    await expectLater(repo.hideDelivery(legacy), throwsA(isA<HubRequestFailed>()));
  });

  for (final halfOpen in [false, true]) {
    test('SSE ${halfOpen ? '丢失心跳' : '正常断流'}后报告离线，只读核对不会吃掉恢复时的删除事件', () async {
      final first = StreamController<List<int>>();
      const handshake = 'data: {"type":"status","status":{"waiting":0,"running":0}}\n\n';
      var count = 0;
      var hasItem = true;
      final client = HubClient(
        HubConnection(baseUrl: Uri.parse('http://hub.test'), token: 'demo'),
        client: MockClient.streaming((request, _) async {
          if (request.url.path.endsWith('/events')) {
            count++;
            return switch (count) {
              1 => http.StreamedResponse(first.stream, 200),
              2 => http.StreamedResponse(Stream.value(utf8.encode(handshake)), 200),
              _ => http.StreamedResponse(const Stream.empty(), 401),
            };
          }
          final page = FeedPage(
            items: [
              if (hasItem) const MessageItem(id: 'old', at: '2026-11-09T14:10:00Z', speaker: Speaker.xuanwu, text: '早'),
            ],
            status: AppStatus.empty,
          );
          return http.StreamedResponse(Stream.value(utf8.encode(jsonEncode(page.toJson()))), 200);
        }),
      );
      addTearDown(client.close);
      final repo = HubFeedRepository(
        client,
        reconnectDelay: Duration.zero,
        heartbeatTimeout: const Duration(milliseconds: 100),
      );
      await repo.load();
      final states = <bool>[];
      final connected = Completer<void>();
      repo.online.addListener(() {
        states.add(repo.online.value);
        if (!connected.isCompleted && repo.online.value) connected.complete();
      });
      final applied = <StreamEvent>[];
      final done = Completer<void>();
      repo.events().listen(
        applied.add,
        onError: (Object err) {
          expect(err, isA<HubUnauthorized>());
          done.complete();
        },
      );
      first.add(utf8.encode(handshake));
      await connected.future;
      hasItem = false;
      expect((await repo.inspect()).items, isEmpty);
      if (!halfOpen) await first.close();
      await done.future;
      if (halfOpen) await first.close();
      expect(states, [true, false, true, false]);
      expect(applied.whereType<FeedRemove>().map((event) => event.id), ['old']);
    });
  }
}
