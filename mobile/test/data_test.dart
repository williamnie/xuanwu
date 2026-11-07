import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:xuanwu_mobile/data/hub_client.dart';
import 'package:xuanwu_mobile/data/pairing.dart';
import 'package:xuanwu_mobile/data/sse.dart';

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
}
