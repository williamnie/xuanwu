import '../contract/app_contract.dart';
import '../contract/app_subjects.dart';
import '../contract/owner_todos.dart';
import 'hub_client.dart';

class OwnerTodoRepository {
  OwnerTodoRepository(this.client);
  final HubClient client;
  static const _timeout = Duration(seconds: 18);

  Future<OwnerTodoList> load(String view) async => OwnerTodoList.fromJson(
    await client.getJson(
      '/api/app/subjects',
      query: {'view': view},
      timeout: _timeout,
    ),
  );

  Future<int> wallTime(String day, String time) async =>
      (await client.getJson(
            '/api/app/subjects',
            query: {'view': 'wallTime', 'day': day, 'time': time},
            timeout: _timeout,
          ))['at']
          as int;

  Future<Json> send(
    String subjectKey,
    String version,
    String requestId,
    Json patch,
  ) => client
      .postJson('/api/app/subject', {
        'op': 'todo',
        'subjectKey': subjectKey,
        'version': version,
        'requestId': requestId,
        'patch': patch,
      })
      .timeout(_timeout);

  Future<Json> snoozeOptions(String cardId) => client.getJson(
    '/api/app/subjects', query: {'view': 'snoozeOptions', 'cardId': cardId}, timeout: _timeout,
  );

  Future<Json> snooze(String key, String version, String requestId, int? until) =>
      client.postJson('/api/app/subject', {'op': 'snooze', 'subjectKey': key, 'version': version, 'requestId': requestId, 'until': until}).timeout(_timeout);

  Future<Json?> receipt(String requestId) async {
    try {
      return await client.getJson(
        '/api/app/subject-receipt',
        query: {'requestId': requestId},
        timeout: _timeout,
      );
    } on HubRequestFailed catch (error) {
      if (error.status == 404) return null;
      rethrow;
    }
  }

  Future<Json> closeUnreceived(String key, String id) => client
      .postJson('/api/app/subject', CloseUnreceived(key, id).toJson())
      .timeout(_timeout);
}
