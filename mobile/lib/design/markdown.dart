import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_markdown_plus/flutter_markdown_plus.dart';
import 'package:markdown/markdown.dart' as md;
import 'package:url_launcher/url_launcher.dart';

import 'theme.dart';
import 'chinese_emphasis.dart';
import 'tokens.g.dart';
import 'widgets.dart';
import '../l10n/l10n.dart';

/// Shared, bounded Markdown rendering. Images are text-only, including file/data URLs.
class XwMarkdown extends StatefulWidget {
  const XwMarkdown({
    super.key,
    required this.data,
    this.fontSize = XwText.say,
    this.openLink,
    this.collapsible = true,
    this.compactHeadings = false,
    this.color,
  });
  final String data;
  final double fontSize;
  final Future<bool> Function(Uri)? openLink;

  /// Parent disclosures (briefs) own their full-text toggle.
  final bool collapsible;
  final bool compactHeadings;

  /// Text colour for secondary surfaces (fact rows); defaults to `tx`.
  final Color? color;
  static const collapseAfter = 4000;
  static const previewLength = 1200;

  @override
  State<XwMarkdown> createState() => _XwMarkdownState();
}

class _XwMarkdownState extends State<XwMarkdown> {
  bool _expanded = false;
  @override
  void didUpdateWidget(XwMarkdown oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (!widget.data.startsWith(oldWidget.data)) _expanded = false;
  }

  Future<void> _open(String href) async {
    final uri = Uri.tryParse(href);
    var success = false;
    if (uri != null &&
        ['https', 'http'].contains(uri.scheme) &&
        uri.host.isNotEmpty &&
        uri.userInfo.isEmpty) {
      try {
        success =
            await (widget.openLink?.call(uri) ??
                launchUrl(uri, mode: LaunchMode.externalApplication));
      } on Object {
        /* Present a short failure instead of a platform error. */
      }
    }
    if (!success && mounted) _notice(context, tr('m.design.markdown.1'));
  }

  @override
  Widget build(BuildContext context) {
    final p = context.xw;
    final tx = widget.color ?? p.tx;
    final long =
        widget.collapsible && widget.data.length > XwMarkdown.collapseAfter;
    final source = long && !_expanded
        ? '${widget.data.substring(0, XwMarkdown.previewLength)}\n\n…'
        : widget.data;
    final body = xwText(widget.fontSize, color: tx, height: 1.55);
    final sub = xwText(XwText.sub, color: tx);
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        MarkdownBody(
          data: source,
          extensionSet: md.ExtensionSet.gitHubFlavored,
          inlineSyntaxes: [ChineseEmphasisSyntax()],
          styleSheet: MarkdownStyleSheet(
            p: body,
            a: sub.copyWith(color: p.run, fontWeight: FontWeight.w600),
            h1: xwText(
              widget.compactHeadings ? widget.fontSize : XwText.title,
              weight: FontWeight.w800,
              color: tx,
            ),
            h2: xwText(
              widget.compactHeadings ? widget.fontSize : XwText.hQueue,
              weight: FontWeight.w800,
              color: tx,
            ),
            h3: xwText(
              widget.compactHeadings ? widget.fontSize : XwText.h,
              weight: FontWeight.w700,
              color: tx,
            ),
            h4: xwText(
              widget.compactHeadings ? widget.fontSize : XwText.body,
              weight: FontWeight.w700,
              color: tx,
            ),
            h5: xwText(
              widget.compactHeadings ? widget.fontSize : XwText.sub,
              weight: FontWeight.w700,
              color: tx,
            ),
            h6: xwText(
              widget.compactHeadings ? widget.fontSize : XwText.cap,
              weight: FontWeight.w700,
              color: tx,
            ),
            strong: xwText(
              widget.fontSize,
              weight: FontWeight.w700,
              color: tx,
              height: 1.55,
            ),
            em: body.copyWith(fontStyle: FontStyle.italic),
            del: body.copyWith(decoration: TextDecoration.lineThrough),
            code: xwText(
              XwText.sub,
              mono: true,
              color: tx,
            ).copyWith(backgroundColor: p.s2),
            blockSpacing: XwSpace.gap,
            listIndent: XwSpace.cardPad,
            listBullet: body,
            blockquote: body.copyWith(color: p.tx2),
            blockquotePadding: const EdgeInsets.all(XwSpace.gap),
            blockquoteDecoration: BoxDecoration(
              color: p.s2,
              borderRadius: BorderRadius.circular(XwRadius.inner),
            ),
            tableHead: xwText(XwText.sub, weight: FontWeight.w700, color: tx),
            tableBody: sub,
            tableBorder: TableBorder.all(color: p.s3),
            tableCellsPadding: const EdgeInsets.all(XwSpace.gap / 2),
            horizontalRuleDecoration: BoxDecoration(
              border: Border(top: BorderSide(color: p.s3)),
            ),
            codeblockPadding: EdgeInsets.zero,
            codeblockDecoration: const BoxDecoration(),
          ),
          imageBuilder: (_, _, alt) => Text(
            alt?.isNotEmpty == true ? alt! : tr('m.design.markdown.2'),
            style: xwText(XwText.sub, color: p.tx3),
          ),
          checkboxBuilder: (checked) => Icon(
            checked ? Icons.check_box_outlined : Icons.check_box_outline_blank,
            color: p.tx3,
            size: XwText.body,
          ),
          builders: {'pre': _CodeBuilder(), 'a': _LinkBuilder(_open)},
          onTapLink: (_, href, _) {
            if (href != null) _open(href);
          },
        ),
        if (long)
          Align(
            alignment: Alignment.centerLeft,
            child: XwLink(
              run: true,
              label: _expanded ? tr('m.design.markdown.3') : tr('m.design.markdown.4'),
              onTap: () => setState(() => _expanded = !_expanded),
            ),
          ),
      ],
    );
  }
}

void _notice(BuildContext context, String text) {
  final p = context.xw;
  ScaffoldMessenger.maybeOf(context)?.showSnackBar(
    SnackBar(
      backgroundColor: p.s2,
      content: Text(text, style: xwText(XwText.sub, color: p.tx)),
    ),
  );
}

class _CodeBuilder extends MarkdownElementBuilder {
  @override
  bool isBlockElement() => true;
  @override
  Widget? visitElementAfterWithContext(
    BuildContext context,
    md.Element element,
    TextStyle? preferredStyle,
    TextStyle? parentStyle,
  ) {
    final code = element.textContent.replaceFirst(RegExp(r'\n$'), '');
    final p = context.xw;
    return Semantics(
      label: tr('m.design.markdown.5'),
      child: GestureDetector(
        behavior: HitTestBehavior.opaque,
        onLongPress: () async {
          var message = tr('m.design.markdown.6');
          try {
            await Clipboard.setData(ClipboardData(text: code));
          } on PlatformException {
            message = tr('m.design.markdown.7');
          }
          if (context.mounted) _notice(context, message);
        },
        child: Container(
          width: double.infinity,
          padding: const EdgeInsets.all(XwSpace.gap),
          decoration: BoxDecoration(
            color: p.s2,
            borderRadius: BorderRadius.circular(XwRadius.tool),
          ),
          child: SingleChildScrollView(
            scrollDirection: Axis.horizontal,
            child: Text(
              code,
              softWrap: false,
              style: xwText(XwText.sub, mono: true, color: p.tx),
            ),
          ),
        ),
      ),
    );
  }
}

class _LinkBuilder extends MarkdownElementBuilder {
  _LinkBuilder(this.open);
  final Future<void> Function(String) open;
  @override
  Widget? visitElementAfterWithContext(
    BuildContext context,
    md.Element element,
    TextStyle? preferredStyle,
    TextStyle? parentStyle,
  ) {
    return Semantics(
      link: true,
      child: XwLink(
        run: true,
        label: element.textContent,
        onTap: () => open(element.attributes['href'] ?? ''),
      ),
    );
  }
}
