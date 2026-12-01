import 'package:flutter/material.dart';
import '../../contract/soul_change.dart';
import '../../design/theme.dart';
import '../../design/tokens.g.dart';
import '../../l10n/l10n.dart';

/// Uses the existing Markdown code block surface, typography and geometry.
class SoulChangeView extends StatelessWidget {
  const SoulChangeView({super.key, required this.change});
  final SoulChange change;

  @override
  Widget build(BuildContext context) {
    final p = context.xw;
    return Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
      Text(tr('m.features.thread.soul_change_view.1'), style: xwText(XwText.cap, color: p.tx2)),
      Text(change.reason, style: xwText(XwText.body, color: p.tx)),
      const SizedBox(height: XwSpace.gap),
      Text(tr('m.features.thread.soul_change_view.2'), style: xwText(XwText.cap, color: p.tx2)),
      if (change.before == null)
        Text(tr('m.features.thread.soul_change_view.3'), style: xwText(XwText.sub, color: p.tx2)),
      Container(
        width: double.infinity,
        padding: const EdgeInsets.all(XwSpace.gap),
        decoration: BoxDecoration(color: p.s2, borderRadius: BorderRadius.circular(XwRadius.tool)),
        child: SelectableText(
          change.before == null ? change.after : change.lines.map((line) => line.display).join('\n'),
          style: xwText(XwText.sub, mono: true, color: p.tx),
        ),
      ),
    ]);
  }
}
