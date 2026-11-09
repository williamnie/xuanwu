import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:xuanwu_mobile/data/hub_client.dart';
import 'package:xuanwu_mobile/data/pairing.dart';
import 'package:xuanwu_mobile/data/sse.dart';
import 'package:xuanwu_mobile/data/feed_repository.dart';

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
  });

  group('hub failure messages', () {
    test('never surface raw bodies; busy hubs read as a retrying state', () {
      expect(hubFailureMessage(503, '{"code":"core_timeout","message":"runner core timed out"}'), '玄武暂时忙不过来，稍后会自动重试');
      expect(hubFailureMessage(500, '<html>stack</html>'), '玄武出了点问题（500），稍后再试');
      expect(hubFailureMessage(400, '{"message":"这张卡已经处理过了"}'), '这张卡已经处理过了');
      expect(hubFailureMessage(400, '{"message":"invalid revision fields"}'), '请求没有成功（400）');
      expect(userFacingError(const FormatException('x')), contains('看不懂'));
      expect(userFacingError(Exception('SocketException: Connection refused')), '连不上玄武，检查网络后会自动重试');
    });
  });
}
