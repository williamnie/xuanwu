import 'dart:async';
import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:xuanwu_mobile/data/hub_client.dart';
import 'package:xuanwu_mobile/data/pairing.dart';
import 'package:xuanwu_mobile/data/sse.dart';
import 'package:xuanwu_mobile/data/feed_repository.dart';

import 'fixtures/countdown_feed.dart';

void main() {
  group('SSE decoder', () {
    test('yields data frames, joins multi-line data, skips comments and retry', () async {
      const raw = 'retry: 1000\n\n: connected\n\ndata: {"a":1}\n\ndata: line1\ndata: line2\n\n: heartbeat\n\n';
      final chunks = [utf8.encode(raw.substring(0, 17)), utf8.encode(raw.substring(17))];
      expect(await decodeSse(Stream.fromIterable(chunks)).toList(), ['{"a":1}', 'line1\nline2']);
    });
  });

  group('pairing uri', () {
    test('parses hub and token', () {
      final c = parsePairingUri(' xuanwu://pair?hub=https%3A%2F%2Fhub.example.ts.net%3A3008&token=abc ');
      expect(c?.baseUrl.toString(), 'https://hub.example.ts.net:3008');
      expect(c?.token, 'abc');
    });

    test('rejects other schemes, missing token and non-http hubs', () {
      expect(parsePairingUri('https://pair?hub=https://x&token=a'), isNull);
      expect(parsePairingUri('xuanwu://pair?hub=https://x'), isNull);
      expect(parsePairingUri('xuanwu://pair?hub=ftp://x&token=a'), isNull);
    });
  });

  group('hub client', () {
    HubClient client(http.Response Function(http.Request) handler) => HubClient(
          HubConnection(baseUrl: Uri.parse('http://hub.local:3008'), token: 't0k'),
          client: MockClient((request) async => handler(request)),
        );

    test('倒数露面向配对的电脑报告卡号和当前版本', () async {
      final card = CountdownFeed.item().card;
      final hub = client((request) {
        expect(request.method, 'POST');
        expect(request.url.path, '/api/app/cards/A1/shown');
        expect(request.headers['Authorization'], 'Bearer t0k');
        expect(jsonDecode(request.body), {'expected_updated_at': card.updatedAt});
        return http.Response('{"ok":true}', 200);
      });
      addTearDown(hub.close);
      await HubFeedRepository(hub).reportShown(card);
    });

    test('brief read uses the paired app endpoint and forwards failures', () async {
      final hub = client((request) {
        expect(request.method, 'POST');
        expect(request.url.path, '/api/app/briefs/42/read');
        expect(request.headers['Authorization'], 'Bearer t0k');
        expect(jsonDecode(request.body), {});
        return http.Response('{"ok":true}', 200);
      });
      addTearDown(hub.close);
      await HubFeedRepository(hub).markBriefRead(42);
      final missing = client((_) => http.Response('{"message":"brief not found"}', 404));
      addTearDown(missing.close);
      await expectLater(HubFeedRepository(missing).markBriefRead(99), throwsA(isA<HubRequestFailed>()));
    });

    test('meta handshake sends bearer token and accepts app.v1', () async {
      late http.Request seen;
      final meta = await client((r) {
        seen = r;
        return http.Response('{"contract":"app.v1","supported_contracts":["app.v1"],"server_time":"2026-11-06T00:00:00.000Z"}', 200);
      }).checkMeta();
      expect(seen.url.toString(), 'http://hub.local:3008/api/app/meta');
      expect(seen.headers['Authorization'], 'Bearer t0k');
      expect(meta.compatible, isTrue);
    });

    test('incompatible hub and bad token surface as typed errors', () async {
      await expectLater(
        client((_) => http.Response('{"contract":"app.v1","supported_contracts":["app.v0"],"server_time":"2026-11-06T00:00:00Z"}', 200)).checkMeta(),
        throwsA(isA<HubIncompatible>()),
      );
      await expectLater(client((_) => http.Response('{"error":"unauthorized"}', 401)).checkMeta(), throwsA(isA<HubUnauthorized>()));
    });

    test('say uses SSE stream, tolerates disconnect after accepted, and falls back to legacy JSON', () async {
      late http.BaseRequest seen;
      final streamingHub = HubClient(
        HubConnection(baseUrl: Uri.parse('http://hub.local:3008'), token: 't0k'),
        client: MockClient.streaming((request, bodyStream) async {
          seen = request;
          final controller = StreamController<List<int>>();
          controller.add(utf8.encode('event: accepted\ndata: {"type":"accepted","ok":true}\n\n'));
          controller.add(utf8.encode(': heartbeat\n\n'));
          controller.add(utf8.encode('event: completed\ndata: {"type":"completed","ok":true}\n\n'));
          unawaited(controller.close());
          return http.StreamedResponse(controller.stream, 200, headers: {'content-type': 'text/event-stream; charset=utf-8'});
        }),
      );
      addTearDown(streamingHub.close);
      await HubFeedRepository(streamingHub).say('你好');
      expect(seen.method, 'POST');
      expect(seen.url.path, '/api/app/messages');
      expect(seen.headers['Accept'], contains('text/event-stream'));

      // 收到 accepted 后中途断流不再误报未确认。
      final droppedAfterAccepted = HubClient(
        HubConnection(baseUrl: Uri.parse('http://hub.local:3008'), token: 't0k'),
        client: MockClient.streaming((request, bodyStream) async {
          final controller = StreamController<List<int>>();
          controller.add(utf8.encode('event: accepted\ndata: {"type":"accepted","ok":true}\n\n'));
          controller.addError(Exception('Connection reset'));
          unawaited(controller.close());
          return http.StreamedResponse(controller.stream, 200, headers: {'content-type': 'text/event-stream'});
        }),
      );
      addTearDown(droppedAfterAccepted.close);
      await HubFeedRepository(droppedAfterAccepted).say('跑久一点');

      // 未受理即失败则抛出错误。
      final rejected = client((_) => http.Response('{"code":"core_timeout"}', 503));
      addTearDown(rejected.close);
      await expectLater(HubFeedRepository(rejected).say('失败'), throwsA(isA<HubRequestFailed>()));

      // 兼容旧版 hub 返回普通 JSON。
      final legacy = client((_) => http.Response('{"ok":true}', 200, headers: {'content-type': 'application/json'}));
      addTearDown(legacy.close);
      await HubFeedRepository(legacy).say('旧版兼容');
    });

    test('没等到回音原样再发，编号不变；发成了再说一遍是新的一句', () async {
      final keys = <String?>[];
      var fail = true;
      final hub = client((r) {
        keys.add(r.headers['Idempotency-Key']);
        return fail ? http.Response('{"message":"busy"}', 503) : http.Response('{"ok":true}', 200, headers: {'content-type': 'application/json'});
      });
      addTearDown(hub.close);
      final repo = HubFeedRepository(hub);
      await expectLater(repo.say('继续'), throwsA(isA<HubRequestFailed>()));
      await expectLater(repo.say('先停下'), throwsA(isA<HubRequestFailed>()));
      await expectLater(repo.say('继续'), throwsA(isA<HubRequestFailed>()));
      fail = false;
      await repo.say('继续');
      await repo.say('继续');
      expect(keys[0], isNotEmpty);
      expect(keys[1], isNot(keys[0]));
      expect(keys[3], keys[2]);
      expect(keys[4], isNot(keys[3]));
    });
  });

  group('hub failure messages', () {
    test('never surface raw bodies; busy hubs read as a retrying state', () {
      expect(hubFailureMessage(503, '{"code":"core_timeout","message":"runner core timed out"}'), '电脑那边正忙，稍后自动重试');
      expect(hubFailureMessage(500, '<html>stack</html>'), '电脑那边出错了（500），稍后再试');
      expect(hubFailureMessage(400, '{"message":"这张卡已经处理过了"}'), '这张卡已经处理过了');
      expect(hubFailureMessage(400, '{"message":"invalid revision fields"}'), '请求没有成功（400）');
      expect(userFacingError(const FormatException('x')), contains('不兼容'));
      expect(userFacingError(Exception('SocketException: Connection refused')), '连不上电脑，检查网络后会自动重试');
    });
  });
}
