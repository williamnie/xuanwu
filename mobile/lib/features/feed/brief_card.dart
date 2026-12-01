import 'package:flutter/material.dart';

import '../../contract/app_contract.dart';
import '../../design/markdown.dart';
import '../../design/theme.dart';
import '../../design/tokens.g.dart';
import '../../design/widgets.dart';
import '../../l10n/l10n.dart';

/// The latest unread brief. Reading removes it; history remains on Web.
class BriefCard extends StatefulWidget {
  const BriefCard({
    super.key,
    required this.brief,
    required this.onRead,
    this.reading = false,
  });
  final BriefItem brief;
  final VoidCallback onRead;
  final bool reading;

  @override
  State<BriefCard> createState() => _BriefCardState();
}

class _BriefCardState extends State<BriefCard> {
  bool _expanded = false;

  @override
  void didUpdateWidget(BriefCard oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.brief.id != widget.brief.id) _expanded = false;
  }

  @override
  Widget build(BuildContext context) {
    final p = context.xw;
    final at = widget.brief.atTime.toLocal();
    final time =
        '${at.hour.toString().padLeft(2, '0')}:${at.minute.toString().padLeft(2, '0')}';
    final body = XwMarkdown(
      data: widget.brief.body,
      fontSize: XwText.body,
      collapsible: false,
    );
    return XwCard(
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Text(
            '${widget.brief.label} · $time',
            style: xwText(XwText.sub, weight: FontWeight.w700, color: p.tx2),
          ),
          const SizedBox(height: XwSpace.gap),
          if (_expanded)
            body
          else
            ClipRect(
              child: ConstrainedBox(
                key: const ValueKey('brief-preview'),
                constraints: BoxConstraints(
                  maxHeight:
                      MediaQuery.textScalerOf(context).scale(XwText.body) *
                      1.55 *
                      4,
                ),
                child: SingleChildScrollView(
                  physics: const NeverScrollableScrollPhysics(),
                  child: body,
                ),
              ),
            ),
          const SizedBox(height: XwSpace.gap),
          Wrap(
            alignment: WrapAlignment.spaceBetween,
            crossAxisAlignment: WrapCrossAlignment.center,
            spacing: XwSpace.gap,
            children: [
              Semantics(
                expanded: _expanded,
                child: TextButton(
                  style: TextButton.styleFrom(
                    foregroundColor: p.tx2,
                    minimumSize: const Size(XwSize.touch, XwSize.touch),
                    textStyle: xwText(XwText.sub, weight: FontWeight.w600),
                  ),
                  onPressed: () => setState(() => _expanded = !_expanded),
                  child: Text(_expanded ? tr('m.features.feed.brief_card.1') : tr('m.features.feed.brief_card.2')),
                ),
              ),
              XwButton(
                label: widget.reading ? tr('m.features.feed.brief_card.3') : tr('m.features.feed.brief_card.4'),
                expand: false,
                onPressed: widget.reading ? null : widget.onRead,
              ),
            ],
          ),
        ],
      ),
    );
  }
}
