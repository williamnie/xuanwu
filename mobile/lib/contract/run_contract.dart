import 'app_contract.dart';

class RunEntry {
  const RunEntry({
    required this.id,
    required this.at,
    required this.kind,
    required this.text,
    required this.state,
    this.detail,
    this.summary,
    this.turnSummary,
    this.retractable = false,
  });
  factory RunEntry.fromJson(Json json) => RunEntry(
    id: json['id'] as String,
    at: json['at'] as String,
    kind: json['kind'] as String,
    text: json['text'] as String,
    state: json['state'] as String,
    detail: json['detail'] as String?,
    summary: json['summary'] as String?,
    turnSummary: json['turn_summary'] == null
        ? null
        : Map<String, Object?>.from(json['turn_summary'] as Map),
    retractable: json['retractable'] as bool? ?? false,
  );
  final String id, at, kind, text, state;
  final String? detail, summary;
  final bool retractable;
  final Json? turnSummary;
  Json toJson() => {
    'id': id,
    'at': at,
    'kind': kind,
    'text': text,
    'state': state,
    if (detail != null) 'detail': detail,
    if (summary != null) 'summary': summary,
    if (turnSummary != null) 'turn_summary': turnSummary,
    if (retractable) 'retractable': true,
  };
}

class RunTimeline {
  const RunTimeline({
    required this.runId,
    required this.title,
    required this.provider,
    required this.status,
    required this.active,
    required this.closed,
    required this.entries,
    required this.approvals,
  });
  factory RunTimeline.fromJson(Json json) {
    if (json['contract'] != 'app.run_timeline.v1') {
      throw const FormatException('unsupported run contract');
    }
    return RunTimeline(
      runId: json['run_id'] as String,
      title: json['title'] as String,
      provider: json['provider'] as String,
      status: json['status'] as String,
      active: json['active'] as bool,
      closed: json['closed'] as bool,
      entries: (json['entries'] as List)
          .map((v) => RunEntry.fromJson(Map<String, Object?>.from(v as Map)))
          .toList(),
      approvals: (json['approvals'] as List)
          .map((v) => AppCard.fromJson(Map<String, Object?>.from(v as Map)))
          .toList(),
    );
  }
  final String runId, title, provider, status;
  final bool active, closed;
  final List<RunEntry> entries;
  final List<AppCard> approvals;
  Json toJson() => {
    'contract': 'app.run_timeline.v1',
    'run_id': runId,
    'title': title,
    'provider': provider,
    'status': status,
    'active': active,
    'closed': closed,
    'entries': entries.map((e) => e.toJson()).toList(),
    'approvals': approvals.map((a) => a.toJson()).toList(),
  };
  RunTimeline apply(Json event) {
    final next = toJson();
    if (event['type'] == 'run.upsert') {
      final entry = RunEntry.fromJson(
        Map<String, Object?>.from(event['entry'] as Map),
      );
      final all = [...entries.where((e) => e.id != entry.id), entry]
        ..sort((a, b) => a.at.compareTo(b.at));
      next['entries'] = all.map((e) => e.toJson()).toList();
    } else if (event['type'] == 'run.state') {
      final ids = event['entry_ids'];
      if (ids is List) {
        final keep = ids.toSet();
        next['entries'] = entries
            .where((e) => keep.contains(e.id))
            .map((e) => e.toJson())
            .toList();
      }
      next['active'] = event['active'];
      next['closed'] = event['closed'];
      next['status'] = event['status'];
      next['approvals'] = event['approvals'];
    } else {
      throw const FormatException('unknown run event');
    }
    return RunTimeline.fromJson(next);
  }
}
