import 'package:markdown/markdown.dart' as md;

/// Keep the standard delimiter stack (nesting, escapes, code and links), but
/// treat Chinese neighbours as word characters for emphasis boundaries.
class ChineseEmphasisSyntax extends md.DelimiterSyntax {
  ChineseEmphasisSyntax()
    : super(
        r'\*+|_{2,}',
        requiresDelimiterRun: true,
        tags: [md.DelimiterTag('em', 1), md.DelimiterTag('strong', 2)],
      );

  static final _chinese = RegExp(
    r'[\u2014\u2018-\u201d\u2026\u2e80-\u2fff\u3001-\u303f\u3400-\u9fff\uf900-\ufaff\uff01-\uff60]',
  );

  String _before(md.InlineParser parser, int start) =>
      start == 0 ? ' ' : parser.source[start - 1];
  String _after(md.InlineParser parser, int end) =>
      end == parser.source.length ? ' ' : parser.source[end];

  @override
  bool tryMatch(md.InlineParser parser, [int? startMatchPos]) {
    final start = startMatchPos ?? parser.pos;
    final match = pattern.matchAsPrefix(parser.source, start);
    if (match == null ||
        !_chinese.hasMatch(
          '${_before(parser, start)}${_after(parser, match.end)}',
        )) {
      return false;
    }
    return super.tryMatch(parser, startMatchPos);
  }

  @override
  bool onMatch(md.InlineParser parser, Match match) {
    final marker = match[0]!;
    final before = _before(parser, match.start);
    final after = _after(parser, match.end);
    // Only a tiny boundary context is normalized, never the user's source.
    final context =
        '${_chinese.hasMatch(before) ? 'a' : before}'
        '$marker${_chinese.hasMatch(after) ? 'a' : after}';
    final node = md.Text(marker);
    final run = md.DelimiterRun.tryParse(
      md.InlineParser(context, parser.document),
      1,
      1 + marker.length,
      syntax: this,
      node: node,
      tags: tags!,
      allowIntraWord: true,
    );
    parser.pushDelimiter(run!);
    parser.addNode(node);
    return true;
  }
}
