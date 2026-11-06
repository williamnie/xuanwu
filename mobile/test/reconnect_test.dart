import 'dart:async';
import 'dart:convert';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:xuanwu_mobile/data/hub_client.dart';
import 'package:xuanwu_mobile/data/feed_repository.dart';
import 'package:xuanwu_mobile/contract/app_contract.dart';

void main() {
  test('reconnect reload removes disappeared items and restores current counts', () async {
    var loads = 0;
    var streams = 0;
    final client = HubClient(HubConnection(baseUrl: Uri.parse('http://hub.local'), token: 'device'), client: MockClient.streaming((request, _) async {
      expect(request.followRedirects, isFalse);
      if (request.url.path.endsWith('/events')) {
        streams++;
        if (streams > 1) return http.StreamedResponse(Stream.value(utf8.encode('unauthorized')), 401);
        return http.StreamedResponse(Stream.value(utf8.encode('data: {"type":"status","status":{"waiting":0,"running":0}}\n\n')), 200);
      }
      loads++;
      return http.StreamedResponse(Stream.value(utf8.encode(jsonEncode({
        'contract': 'app.v1', 'status': {'waiting': 0, 'running': 0},
        'items': loads == 1 ? [{'type': 'message', 'id': 'old', 'role': 'xuanwu', 'text': 'old', 'at': '2026-11-06T00:00:00Z'}] : [],
      }))), 200);
    }));
    final repo = HubFeedRepository(client, reconnectDelay: Duration.zero);
    await repo.load();
    final events = <StreamEvent>[];
    final done = Completer<void>();
    repo.events().listen(events.add, onError: (Object error) { expect(error, isA<HubUnauthorized>()); done.complete(); });
    await done.future;
    expect(loads, 2);
    expect(events.first, isA<FeedRemove>());
    expect((events.first as FeedRemove).id, 'old');
    expect(events.last, isA<StatusUpdate>());
    client.close();
  });

  test('client rejects redirects without forwarding bearer credentials', () async {
    var requests = 0;
    final client = HubClient(HubConnection(baseUrl: Uri.parse('http://paired.local:3008'), token: 'secret'), client: MockClient((request) async {
      requests++;
      expect(request.url.host, 'paired.local');
      expect(request.followRedirects, isFalse);
      return http.Response('', 302, headers: {'location': 'http://other.local/steal'});
    }));
    await expectLater(client.checkMeta(), throwsA(isA<HubRequestFailed>()));
    expect(requests, 1);
    client.close();
  });
}
