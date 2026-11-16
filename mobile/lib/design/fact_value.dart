import 'package:flutter/material.dart';

import 'markdown.dart';
import 'theme.dart';
import 'tokens.g.dart';
import 'widgets.dart';

/// Shared by plan cards, the decision dock and expanded activity cards.
class FactValue extends StatefulWidget {
  const FactValue({super.key, required this.value, this.label, this.style});
  final String value;
  final String? label;
  final TextStyle? style;

  @override
  State<FactValue> createState() => _FactValueState();
}

class _FactValueState extends State<FactValue> {
  bool _expanded = false;
  final _scroll = ScrollController();
  bool _overflow = false;

  @override
  void didUpdateWidget(FactValue oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.value != widget.value) _expanded = false;
  }

  @override
  void dispose() {
    _scroll.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final style = widget.style ?? xwText(XwText.body, color: context.xw.tx);
    final label = widget.label;
    if (!RegExp(r'\n|#|- |\*|__|`|\[').hasMatch(widget.value)) {
      return Text(
        label == null ? widget.value : '$label · ${widget.value}',
        style: style,
      );
    }
    final size = style.fontSize ?? XwText.body;
    final height = MediaQuery.textScalerOf(context).scale(size) * 1.55 * 12;
    // Measure actual Markdown layout (including wrapped lines and block gaps).
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (!mounted || !_scroll.hasClients || _expanded) return;
      final overflow = _scroll.position.maxScrollExtent > 0;
      if (overflow != _overflow) setState(() => _overflow = overflow);
    });
    final body = XwMarkdown(
      data: widget.value,
      fontSize: size,
      compactHeadings: true,
      collapsible: false,
    );
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        if (label != null) Text(label, style: style),
        if (_expanded)
          body
        else
          ClipRect(
            child: ConstrainedBox(
              constraints: BoxConstraints(maxHeight: height),
              child: SingleChildScrollView(
                controller: _scroll,
                physics: const NeverScrollableScrollPhysics(),
                child: body,
              ),
            ),
          ),
        if (_overflow || _expanded)
          Align(
            alignment: Alignment.centerLeft,
            child: XwLink(
              run: true,
              label: _expanded ? '收起全文' : '展开全文',
              onTap: () => setState(() => _expanded = !_expanded),
            ),
          ),
      ],
    );
  }
}
