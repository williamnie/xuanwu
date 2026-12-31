import '../contract/app_contract.dart';
import '../contract/app_subjects.dart';
import 'hub_client.dart';

enum UnknownActionDisposition { open, folded, handled }

UnknownActionDisposition _parseDisposition(Object? raw) => switch (raw) {
  'folded' => UnknownActionDisposition.folded,
  'handled' => UnknownActionDisposition.handled,
  _ => UnknownActionDisposition.open,
};

class UnknownActionRow {
  const UnknownActionRow({
    required this.subjectKey,
    required this.version,
    required this.ref,
    required this.title,
    required this.disposition,
    this.at,
    this.matterId,
    this.decisionId,
    this.basisVersion,
    this.evidenceSummary,
  });

  final String subjectKey;
  final String version;
  final String ref;
  final String title;
  final int? at;
  final UnknownActionDisposition disposition;
  final String? matterId;
  final String? decisionId;
  final String? basisVersion;
  final String? evidenceSummary;

  factory UnknownActionRow.fromJson(Json json) {
    final subjectKey = (json['subjectKey'] as String? ?? '').trim();
    final ref = (json['ref'] as String? ?? '').trim();
    final title = (json['title'] as String? ?? '').trim();
    return UnknownActionRow(
      subjectKey: subjectKey,
      version: (json['version'] as String? ?? '').trim(),
      ref: ref.isEmpty ? subjectKey : ref,
      title: title.isEmpty ? (ref.isEmpty ? subjectKey : ref) : title,
      at: (json['at'] as num?)?.toInt(),
      disposition: _parseDisposition(json['disposition']),
      matterId: (json['matterId'] as String?)?.trim(),
      decisionId: (json['decisionId'] as String?)?.trim(),
      basisVersion: (json['basisVersion'] as String?)?.trim(),
      evidenceSummary: (json['evidenceSummary'] as String?)?.trim(),
    );
  }
}

enum SessionCorrectionReason { handled, unneeded, notMine, ignore, delegate, undo }

SessionCorrectionReason _parseCorrectionReason(Object? raw) => switch (raw) {
  'handled' => SessionCorrectionReason.handled,
  'unneeded' => SessionCorrectionReason.unneeded,
  'notMine' => SessionCorrectionReason.notMine,
  'ignore' => SessionCorrectionReason.ignore,
  'delegate' => SessionCorrectionReason.delegate,
  'undo' => SessionCorrectionReason.undo,
  _ => SessionCorrectionReason.handled,
};

class SessionCorrectionRow {
  const SessionCorrectionRow({
    required this.subjectKey,
    required this.version,
    required this.reason,
    this.todoId,
    this.title,
    this.at,
    this.matterId,
    this.decisionId,
    this.basisVersion,
    this.evidenceSummary,
  });

  final String subjectKey;
  final String version;
  final SessionCorrectionReason reason;
  final int? todoId;
  final String? title;
  final int? at;
  final String? matterId;
  final String? decisionId;
  final String? basisVersion;
  final String? evidenceSummary;

  factory SessionCorrectionRow.fromJson(Json json) => SessionCorrectionRow(
    subjectKey: (json['subjectKey'] as String? ?? '').trim(),
    version: (json['version'] as String? ?? '').trim(),
    reason: _parseCorrectionReason(json['reason']),
    todoId: (json['todoId'] as num?)?.toInt(),
    title: (json['title'] as String?)?.trim(),
    at: (json['at'] as num?)?.toInt(),
    matterId: (json['matterId'] as String?)?.trim(),
    decisionId: (json['decisionId'] as String?)?.trim(),
    basisVersion: (json['basisVersion'] as String?)?.trim(),
    evidenceSummary: (json['evidenceSummary'] as String?)?.trim(),
  );
}

class S6SubjectRepository {
  S6SubjectRepository(this.client);

  final HubClient client;
  static const _timeout = Duration(seconds: 18);

  Future<List<UnknownActionRow>> unknownActions() async {
    final data = await client.getJson(
      '/api/app/subjects',
      query: const {'view': 'unknownActions'},
      timeout: _timeout,
    );
    final raw = data['rows'];
    if (raw is! List) return const [];
    return [
      for (final item in raw)
        if (item is Map<String, Object?>) UnknownActionRow.fromJson(item),
    ];
  }

  Future<Json> ackUnknown(
    String subjectKey,
    String version,
    String requestId,
    UnknownActionDisposition reason,
  ) => client
      .postJson('/api/app/subject', {
        'op': 'ackUnknown',
        'subjectKey': subjectKey,
        'version': version,
        'requestId': requestId,
        'reason': reason.name,
      })
      .timeout(_timeout);

  Future<List<SessionCorrectionRow>> sessionCorrections() async {
    final data = await client.getJson(
      '/api/app/subjects',
      query: const {'view': 'sessionCorrections'},
      timeout: _timeout,
    );
    final raw = data['rows'];
    if (raw is! List) return const [];
    return [
      for (final item in raw)
        if (item is Map<String, Object?>) SessionCorrectionRow.fromJson(item),
    ];
  }

  Future<Json> correctSession(
    String subjectKey,
    String version,
    String requestId,
    SessionCorrectionReason reason,
  ) => client
      .postJson('/api/app/subject', {
        'op': 'correctSession',
        'subjectKey': subjectKey,
        'version': version,
        'requestId': requestId,
        'reason': reason.name,
      })
      .timeout(_timeout);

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

  Future<Json> closeUnreceived(String subjectKey, String requestId) => client
      .postJson('/api/app/subject', CloseUnreceived(subjectKey, requestId).toJson())
      .timeout(_timeout);
}
