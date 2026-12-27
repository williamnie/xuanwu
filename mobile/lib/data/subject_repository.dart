import '../contract/app_subjects.dart';
import 'hub_client.dart';

abstract interface class SubjectRepository {
  Future<SubjectCommits> commits(String key);
  Future<SubjectReceipt> submit(SessionRequest review);
  Future<SubjectReceipt?> receipt(String requestId);
}

class HubSubjectRepository implements SubjectRepository {
  HubSubjectRepository(this.client);

  final HubClient client;
  static const _timeout = Duration(seconds: 18);

  @override
  Future<SubjectCommits> commits(String key) async => SubjectCommits.fromJson(
    await client.getJson(
      '/api/app/subjects',
      query: {'view': 'commits', 'key': key},
      timeout: _timeout,
    ),
  );

  @override
  Future<SubjectReceipt> submit(SessionRequest review) async =>
      SubjectReceipt.fromJson(
        await client
            .postJson('/api/app/subject', review.toJson())
            .timeout(_timeout),
      );

  @override
  Future<SubjectReceipt?> receipt(String requestId) async {
    try {
      return SubjectReceipt.fromJson(
        await client.getJson(
          '/api/app/subject-receipt',
          query: {'requestId': requestId},
          timeout: _timeout,
        ),
      );
    } on HubRequestFailed catch (error) {
      if (error.status == 404) return null;
      rethrow;
    }
  }
}
