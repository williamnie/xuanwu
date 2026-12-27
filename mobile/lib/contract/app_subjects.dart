import 'app_contract.dart';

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

class SubjectReview {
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
    if (json['op'] != 'review')
      throw const FormatException('unknown subject operation');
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

  final String subjectKey, version, requestId, sha;
  final String? baseSha, requestedAgent;
  final List<String> requirements, paths;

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
    this.rev,
  );

  factory SubjectReceipt.fromJson(Json json) {
    final result = json['result'] as Json?;
    return SubjectReceipt(
      json['requestId'] as String,
      json['subjectKey'] as String,
      json['state'] as String,
      result?['deliveryId'] as String?,
      result?['rev'] as int?,
    );
  }

  final String requestId, subjectKey, state;
  final String? deliveryId;
  final int? rev;
  bool get applied => state == 'applied' && deliveryId != null && rev != null;

  Json toJson() => {
    'requestId': requestId,
    'subjectKey': subjectKey,
    'state': state,
    if (deliveryId != null) 'result': {'deliveryId': deliveryId, 'rev': rev},
  };
}
