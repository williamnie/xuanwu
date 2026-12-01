import 'package:flutter/material.dart';

import '../../contract/app_contract.dart';
import '../../design/theme.dart';
import '../../design/tokens.g.dart';
import '../../l10n/l10n.dart';

/// A local disclosure for completed handoffs, separate from session summaries.
class DeliveredGroup extends StatefulWidget {
  const DeliveredGroup({
    super.key,
    required this.cards,
    required this.cardBuilder,
  });
  final List<AppCard> cards;
  final Widget Function(AppCard) cardBuilder;

  @override
  State<DeliveredGroup> createState() => _DeliveredGroupState();
}

class _DeliveredGroupState extends State<DeliveredGroup> {
  bool _expanded = false;

  @override
  Widget build(BuildContext context) {
    final p = context.xw;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Semantics(
          button: true,
          expanded: _expanded,
          child: Material(
            color: p.s1,
            borderRadius: BorderRadius.circular(XwRadius.card),
            child: InkWell(
              borderRadius: BorderRadius.circular(XwRadius.card),
              onTap: () => setState(() => _expanded = !_expanded),
              child: Padding(
                padding: const EdgeInsets.all(XwSpace.cardPad),
                child: Row(
                  children: [
                    Expanded(
                      child: Text(
                        tr('m.features.feed.delivered_group.1', {'length': widget.cards.length}),
                        style: xwText(
                          XwText.sub,
                          weight: FontWeight.w700,
                          color: p.tx,
                        ),
                      ),
                    ),
                    Icon(
                      _expanded
                          ? Icons.expand_less_rounded
                          : Icons.chevron_right_rounded,
                      color: p.tx2,
                    ),
                  ],
                ),
              ),
            ),
          ),
        ),
        if (_expanded)
          for (final card in widget.cards.reversed) ...[
            const SizedBox(height: XwSpace.gap),
            widget.cardBuilder(card),
          ],
      ],
    );
  }
}
