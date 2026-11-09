import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../contract/app_contract.dart';
import '../../design/theme.dart';
import '../../design/tokens.g.dart';
import '../../state/agent_session_state.dart';
import 'session_card.dart' show sessionRelativeTime;

/// Completed sessions, newest first. Questions keep their full card in the feed.
class AgentSessionDigest extends ConsumerStatefulWidget {
  const AgentSessionDigest({
    super.key,
    required this.cards,
    required this.onSeenAll,
  });

  final List<AppCard> cards;
  final VoidCallback? onSeenAll;

  @override
  ConsumerState<AgentSessionDigest> createState() => _AgentSessionDigestState();
}

class _AgentSessionDigestState extends ConsumerState<AgentSessionDigest> {
  bool _expanded = false;

  @override
  Widget build(BuildContext context) {
    final p = context.xw;
    final now = ref.watch(sessionCardClockProvider)();
    return Material(
      color: p.s1,
      borderRadius: BorderRadius.circular(XwRadius.card),
      clipBehavior: Clip.antiAlias,
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Semantics(
            button: true,
            expanded: _expanded,
            child: InkWell(
              onTap: () => setState(() => _expanded = !_expanded),
              child: Padding(
                padding: const EdgeInsets.all(XwSpace.cardPad),
                child: Row(
                  children: [
                    Expanded(
                      child: Text(
                        'code agent 跑完 ${widget.cards.length} 个会话',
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
                      color: p.run,
                    ),
                  ],
                ),
              ),
            ),
          ),
          if (_expanded) ...[
            for (final card in widget.cards)
              InkWell(
                key: ValueKey('session-row-${card.id}'),
                onTap: () => context.push(
                  '/session/${Uri.encodeComponent(card.subject.id)}',
                ),
                child: ConstrainedBox(
                  constraints: const BoxConstraints(minHeight: XwSize.touch),
                  child: Padding(
                    padding: const EdgeInsets.symmetric(
                      horizontal: XwSpace.cardPad,
                      vertical: XwSpace.gap / 2,
                    ),
                    child: LayoutBuilder(
                      builder: (context, constraints) => Row(
                        children: [
                          ConstrainedBox(
                            constraints: BoxConstraints(
                              maxWidth: constraints.maxWidth / 4,
                            ),
                            child: Text(
                              card.source?.trim().isNotEmpty == true
                                  ? card.source!.split(' · ').first.trim()
                                  : card.label,
                              maxLines: 1,
                              overflow: TextOverflow.ellipsis,
                              style: xwText(XwText.cap, color: p.tx2),
                            ),
                          ),
                          Padding(
                            padding: const EdgeInsets.symmetric(
                              horizontal: XwSpace.gap / 4,
                            ),
                            child: Text(
                              '·',
                              style: xwText(XwText.cap, color: p.tx3),
                            ),
                          ),
                          Expanded(
                            child: Text(
                              card.headline,
                              maxLines: 1,
                              overflow: TextOverflow.ellipsis,
                              style: xwText(XwText.sub, color: p.tx),
                            ),
                          ),
                          Padding(
                            padding: const EdgeInsets.symmetric(
                              horizontal: XwSpace.gap / 4,
                            ),
                            child: Text(
                              '·',
                              style: xwText(XwText.cap, color: p.tx3),
                            ),
                          ),
                          Text(
                            sessionRelativeTime(card.updatedAtTime, now),
                            style: xwText(XwText.cap, color: p.tx3),
                          ),
                        ],
                      ),
                    ),
                  ),
                ),
              ),
            Align(
              alignment: Alignment.centerRight,
              child: Padding(
                padding: const EdgeInsets.symmetric(
                  horizontal: XwSpace.cardPad,
                ),
                child: TextButton(
                  style: TextButton.styleFrom(
                    foregroundColor: p.run,
                    disabledForegroundColor: p.tx3,
                    minimumSize: const Size(XwSize.touch, XwSize.touch),
                    textStyle: xwText(XwText.sub, weight: FontWeight.w600),
                  ),
                  onPressed: widget.onSeenAll,
                  child: const Text('全部看过'),
                ),
              ),
            ),
          ],
        ],
      ),
    );
  }
}
