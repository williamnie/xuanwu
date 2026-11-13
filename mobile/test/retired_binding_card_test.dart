import 'dart:convert';
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:xuanwu_mobile/contract/app_contract.dart';
import 'package:xuanwu_mobile/data/feed_repository.dart';
import 'package:xuanwu_mobile/data/hub_client.dart';

void main() {
  final card = jsonDecode(File('test/fixtures/legacy_binding_card.json').readAsStringSync()) as Json;
  final legacy = {'type': 'card', 'id': card['id'], 'at': card['updated_at'], 'card': card};
  final message = {'type': 'message', 'id': 'kept', 'role': 'xuanwu', 'text': '保留消息', 'at': card['updated_at']};
  final status = {'waiting': 0, 'running': 0};

  test('retired binding card is absent from the exported contract', () {
    final schema = File('contract/app.v1.schema.json').readAsStringSync();
    expect(schema, isNot(contains((card['subject_ref'] as Json)['type'] as String)));
  });

  test('old hub binding card is skipped while other page items survive', () {
    final page = FeedPage.fromJson({'contract': 'app.v1', 'status': status, 'items': [legacy, message]});
    expect(page.items.map((item) => item.id), ['kept']);
  });

  test('old hub binding SSE is skipped without reconnecting or losing later events', () async {
    var connections = 0;
    final client = HubClient(HubConnection(baseUrl: Uri.parse('http://hub.local'), token: 'test'),
      client: MockClient.streaming((request, _) async {
        if (request.url.path.endsWith('/events')) {
          connections++;
          final events = [
            {'type': 'status', 'status': status},
            {'type': 'feed.upsert', 'item': legacy},
            {'type': 'feed.upsert', 'item': message},
          ];
          return http.StreamedResponse(Stream.value(utf8.encode(events.map((event) => 'data: ${jsonEncode(event)}\n\n').join())), 200);
        }
        return http.StreamedResponse(Stream.value(utf8.encode(jsonEncode({
          'contract': 'app.v1', 'status': status, 'items': <Object>[],
        }))), 200);
      }));
    addTearDown(client.close);
    final repo = HubFeedRepository(client);
    final events = await repo.events().take(2).toList().timeout(const Duration(seconds: 5));
    expect(events.first, isA<StatusUpdate>());
    expect((events.last as FeedUpsert).item.id, 'kept');
    expect(connections, 1);
  });
}
