/// Optional display-only projection of the proposal's original revision.
class SoulChange {
  const SoulChange({required this.reason, required this.before, required this.after, required this.lines});
  factory SoulChange.fromJson(Map<String, dynamic> json) => SoulChange(
    reason: json['reason'] as String, before: json['before'] as String?, after: json['after'] as String,
    lines: [for (final line in json['lines'] as List) SoulChangeLine(line['kind'] as String, line['text'] as String)],
  );
  final String reason;
  final String? before;
  final String after;
  final List<SoulChangeLine> lines;
  Map<String, dynamic> toJson() => {'reason': reason, 'before': before, 'after': after,
    'lines': [for (final line in lines) {'kind': line.kind, 'text': line.text}]};
}

class SoulChangeLine {
  const SoulChangeLine(this.kind, this.text);
  final String kind;
  final String text;
  String get display => '${kind == 'added' ? '+' : kind == 'removed' ? '−' : ' '} $text';
}
