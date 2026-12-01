import 'package:flutter/material.dart';
import '../../contract/app_contract.dart';
import '../../design/markdown.dart';
import '../../design/theme.dart';
import '../../design/tokens.g.dart';
import '../../state/assistant_name.dart';
import '../../l10n/l10n.dart';

/// 玄武总结的候选技能（ADR-XW-0101）：说清这是玄武想学的做法，不是等你办的事。
/// 复用 Soul 卡的区域语言：cap 标签 + s2 / inner 底的正文区，无新令牌。
class SkillCandidateView extends StatelessWidget {
  const SkillCandidateView({super.key, required this.card});
  final AppCard card;

  @override
  Widget build(BuildContext context) {
    final p = context.xw;
    final body = card.body?.trim();
    return Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
      Text(tr('m.features.thread.skill_candidate_view.1', {'v': assistantNameOf(context)}), style: xwText(XwText.sub, color: p.tx2)),
      const SizedBox(height: XwSpace.gap),
      if (body != null && body.isNotEmpty)
        Container(
          padding: const EdgeInsets.all(12),
          decoration: BoxDecoration(color: p.s2, borderRadius: BorderRadius.circular(XwRadius.inner)),
          child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
            Text(tr('m.features.thread.skill_candidate_view.2', {'v': assistantNameOf(context)}), style: xwText(XwText.cap, color: p.tx2)),
            const SizedBox(height: 4),
            XwMarkdown(data: body, fontSize: XwText.sub, compactHeadings: true),
          ]),
        ),
      const SizedBox(height: XwSpace.gap),
      Text(tr('m.features.thread.skill_candidate_view.3', {'v': assistantNameOf(context)}), style: xwText(XwText.cap, color: p.tx3)),
      const SizedBox(height: 4),
    ]);
  }
}
