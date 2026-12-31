import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../contract/app_contract.dart';
import '../../design/theme.dart';
import '../../design/tokens.g.dart';
import '../../design/widgets.dart';
import '../../state/agent_session_state.dart';
import '../../state/feed_state.dart';
import '../../state/s6_subject_state.dart';
import '../thread/s6_subject_sheets.dart';
import '../thread/thread_controls.dart';
import '../../l10n/l10n.dart';

String sessionRelativeTime(DateTime updated, DateTime now) {
  final age = now.difference(updated);
  if (age.inMinutes < 1) return tr('m.features.feed.session_card.1');
  if (age.inHours < 1) return tr('m.features.feed.session_card.2', {'inMinutes': age.inMinutes});
  if (age.inDays < 1) return tr('m.features.feed.session_card.3', {'inHours': age.inHours});
  return tr('m.features.feed.session_card.4', {'inDays': age.inDays});
}

/// Selected design A: a conclusion, or the question that needs the user's attention.
class SessionCard extends ConsumerWidget {
  const SessionCard({super.key, required this.card, required this.onDecision});
  final AppCard card;
  final ValueChanged<CardAction> onDecision;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final p = context.xw;
    final question = card.kind == CardKind.decide;
    final seen = card.sessionSeenAction;
    final command = card.resumeCommand;
    final canCorrect = canCorrectSessionCard(card) &&
        ref.watch(s6SubjectActionsProvider) != null &&
        ref.watch(feedControllerProvider.select((s) => s.status.subjectsVersion)) != null;
    return XwCard(
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Row(
            children: [
              Expanded(
                child: Align(
                  alignment: Alignment.centerLeft,
                  child: XwStatusPill(
                    // 玄武转进会话的续聊在跑时 tone=run、没送进时 tone=problem，照后端给的色。
                    tone: card.tone,
                    label: card.label,
                    showDot: false,
                  ),
                ),
              ),
              const SizedBox(width: XwSpace.gap),
              Text(
                sessionRelativeTime(
                  card.updatedAtTime,
                  ref.watch(sessionCardClockProvider)(),
                ),
                style: xwText(XwText.cap, color: p.tx3),
              ),
            ],
          ),
          const SizedBox(height: XwSpace.gap),
          Text(
            card.headline,
            style: xwText(
              XwText.h,
              weight: FontWeight.w700,
              color: p.tx,
              height: 1.4,
            ),
          ),
          if (card.body case final body?) ...[
            const SizedBox(height: XwSpace.gap),
            if (question)
              Container(
                key: const ValueKey('session-question'),
                padding: const EdgeInsets.all(XwSpace.gap),
                decoration: BoxDecoration(
                  color: p.s2,
                  borderRadius: BorderRadius.circular(XwRadius.inner),
                ),
                child: Text(
                  body,
                  style: xwText(XwText.sub, color: p.tx, height: 1.5),
                ),
              )
            else
              Text(body, style: xwText(XwText.sub, color: p.tx2, height: 1.55)),
          ],
          if (card.source case final source?) ...[
            const SizedBox(height: XwSpace.gap),
            Text(source, style: xwText(XwText.cap, color: p.tx3, height: 1.5)),
          ],
          if (question)
            Align(alignment: Alignment.centerLeft, child: XwLink(run: true, label: tr('m.common.reply'), onTap: () => context.push('/session/${Uri.encodeComponent(card.subject.id)}?reply=1'))),
          const SizedBox(height: XwSpace.gap),
          Row(
            children: [
              XwButton(
                label: card.primaryNavigation?.label ?? tr('m.features.feed.session_card.5'),
                variant: XwButtonVariant.run,
                onPressed: () => context.push(
                  '/session/${Uri.encodeComponent(card.subject.id)}',
                ),
              ),
              if (seen != null) ...[
                const SizedBox(width: XwSpace.gap / 2),
                XwButton(
                  label: seen.label,
                  expand: false,
                  onPressed: () => onDecision(seen),
                ),
              ],
            ],
          ),
          if (canCorrect)
            Align(
              alignment: Alignment.centerLeft,
              child: ThreadAction(
                tr('m.s6.session_correct_btn'),
                () => showSessionCorrectionSheet(context, card),
              ),
            ),
          if (command != null) ...[
            const SizedBox(height: XwSpace.gap),
            TextButton(
              style: TextButton.styleFrom(
                padding: EdgeInsets.zero,
                minimumSize: const Size(0, XwSize.touch),
              ),
              onPressed: () async {
                var message = tr('m.features.feed.session_card.6');
                try {
                  await Clipboard.setData(ClipboardData(text: command));
                } on PlatformException {
                  message = tr('m.features.feed.session_card.7');
                }
                if (!context.mounted) return;
                ScaffoldMessenger.of(context).showSnackBar(
                  SnackBar(
                    backgroundColor: p.s2,
                    content: Text(
                      message,
                      style: xwText(XwText.sub, color: p.tx),
                    ),
                  ),
                );
              },
              child: Row(
                children: [
                  Expanded(
                    child: Text(
                      tr('m.features.feed.session_card.8'),
                      style: xwText(XwText.cap, color: p.tx3),
                    ),
                  ),
                  Text(
                    tr('m.features.feed.session_card.9'),
                    style: xwText(
                      XwText.cap,
                      weight: FontWeight.w600,
                      color: p.run,
                    ),
                  ),
                ],
              ),
            ),
          ],
        ],
      ),
    );
  }
}
