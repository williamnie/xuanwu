import 'app_contract.dart';

/// 事项行和行内待决定项共用这些可选字段。旧中枢返回的空值保持为空。
class SubjectEvidence {
  const SubjectEvidence({this.matterId, this.decisionId, this.basisVersion, this.evidenceSummary});

  factory SubjectEvidence.fromJson(Json json) => SubjectEvidence(
    matterId: json['matterId'] as String?,
    decisionId: json['decisionId'] as String?,
    basisVersion: json['basisVersion'] as String?,
    evidenceSummary: json['evidenceSummary'] as String?,
  );

  final String? matterId, decisionId, basisVersion, evidenceSummary;

  Json toJson() => {
    if (matterId != null) 'matterId': matterId,
    if (decisionId != null) 'decisionId': decisionId,
    if (basisVersion != null) 'basisVersion': basisVersion,
    if (evidenceSummary != null) 'evidenceSummary': evidenceSummary,
  };
}

class SubjectCommit {
  const SubjectCommit(this.sha, this.title, this.at);

  factory SubjectCommit.fromJson(Json json) => SubjectCommit(
    json['sha'] as String,
    json['title'] as String,
    json['at'] as int,
  );

  final String sha, title;
  final int at;

  Json toJson() => {'sha': sha, 'title': title, 'at': at};
}

class SubjectCommits {
  const SubjectCommits(
    this.subjectKey,
    this.version,
    this.branch,
    this.commits,
  );

  factory SubjectCommits.fromJson(Json json) => SubjectCommits(
    json['subjectKey'] as String,
    json['version'] as String,
    json['branch'] as String?,
    [
      for (final item in json['commits'] as List)
        SubjectCommit.fromJson(item as Json),
    ],
  );

  final String subjectKey, version;
  final String? branch;
  final List<SubjectCommit> commits;

  Json toJson() => {
    'subjectKey': subjectKey,
    'version': version,
    'branch': branch,
    'commits': [for (final commit in commits) commit.toJson()],
  };
}

sealed class SessionRequest {
  const SessionRequest();
  String get subjectKey;
  String get requestId;
  Json toJson();
}

/// 只有中枢明确确认原编号没有受理，才允许释放本地占位。
class CloseUnreceived extends SessionRequest {
  const CloseUnreceived(this.subjectKey, this.requestId);
  factory CloseUnreceived.fromJson(Json json) {
    if (json['op'] != 'closeUnreceived') {
      throw const FormatException('invalid close operation');
    }
    return CloseUnreceived(json['subjectKey'] as String, json['requestId'] as String);
  }

  @override
  final String subjectKey, requestId;
  @override
  Json toJson() => {'op': 'closeUnreceived', 'subjectKey': subjectKey, 'requestId': requestId};
}

class SessionFollowup extends SessionRequest {
  const SessionFollowup.takeover(this.target, this.requestId, this.instruction)
    : path = null,
      baseSha = null,
      reportBy = null;
  const SessionFollowup.watch(
    this.target,
    this.requestId,
    this.path,
    this.baseSha,
    this.reportBy,
  ) : instruction = null;
  final SubjectCommits target;
  @override
  final String requestId;
  final String? instruction, path, baseSha;
  final int? reportBy;
  @override
  String get subjectKey => target.subjectKey;
  @override
  Json toJson() => {
    'op': instruction != null ? 'takeover' : 'watchNext',
    'subjectKey': subjectKey,
    'version': target.version,
    'requestId': requestId,
    if (instruction != null)
      'instruction': instruction
    else ...{
      'path': path,
      'baseSha': baseSha,
      'reportBy': reportBy,
    },
  };
}

class SubjectReview extends SessionRequest {
  const SubjectReview({
    required this.subjectKey,
    required this.version,
    required this.requestId,
    required this.sha,
    required this.requirements,
    required this.paths,
    this.baseSha,
    this.requestedAgent,
  });

  factory SubjectReview.fromJson(Json json) {
    if (json['op'] != 'review') {
      throw const FormatException('unknown subject operation');
    }
    return SubjectReview(
      subjectKey: json['subjectKey'] as String,
      version: json['version'] as String,
      requestId: json['requestId'] as String,
      sha: json['sha'] as String,
      baseSha: json['baseSha'] as String?,
      requestedAgent: json['requestedAgent'] as String?,
      requirements: List<String>.from(json['requirements'] as List),
      paths: List<String>.from(json['paths'] as List? ?? const []),
    );
  }

  @override
  final String subjectKey, requestId;
  final String version, sha;
  final String? baseSha, requestedAgent;
  final List<String> requirements, paths;

  @override
  Json toJson() => {
    'op': 'review',
    'subjectKey': subjectKey,
    'version': version,
    'requestId': requestId,
    'sha': sha,
    'requirements': requirements,
    if (paths.isNotEmpty) 'paths': paths,
    if (baseSha != null) 'baseSha': baseSha,
    if (requestedAgent != null) 'requestedAgent': requestedAgent,
  };
}

class SubjectReceipt {
  const SubjectReceipt(
    this.requestId,
    this.subjectKey,
    this.state,
    this.deliveryId,
    this.rev, {
    this.todoId,
    this.actionRef,
  });

  factory SubjectReceipt.fromJson(Json json) {
    final result = json['result'] as Json?;
    return SubjectReceipt(
      json['requestId'] as String,
      json['subjectKey'] as String,
      json['state'] as String,
      result?['deliveryId'] as String?,
      result?['rev'] as int?,
      todoId: result?['todoId'] as int?,
      actionRef: result?['actionRef'] as String?,
    );
  }

  final String requestId, subjectKey, state;
  final String? deliveryId;
  final int? rev, todoId;
  final String? actionRef;
  bool get applied =>
      state == 'applied' &&
      (rev ?? 0) > 0 &&
      ((deliveryId?.isNotEmpty == true &&
              todoId == null &&
              actionRef == null) ||
          (deliveryId == null &&
              (todoId ?? 0) > 0 &&
              (actionRef == null ||
                  RegExp(r'^A[1-9][0-9]*$').hasMatch(actionRef!))));

  Json toJson() => {
    'requestId': requestId,
    'subjectKey': subjectKey,
    'state': state,
    if (deliveryId != null) 'result': {'deliveryId': deliveryId, 'rev': rev},
    if (todoId != null)
      'result': {
        'todoId': todoId,
        'rev': rev,
        if (actionRef != null) 'actionRef': actionRef,
      },
  };
}
