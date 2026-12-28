import 'package:flutter/material.dart';
import 'package:go_router/go_router.dart';

import '../../contract/app_contract.dart';
import '../../design/theme.dart';
import '../../design/fact_value.dart';
import '../../design/tokens.g.dart';
import '../../design/widgets.dart';
import '../../design/markdown.dart';
import 'session_card.dart';
import '../../l10n/l10n.dart';
import '../../state/assistant_name.dart';

typedef CardDecisionCallback = void Function(AppCard card, CardAction action, {String? choiceId});

/// 一张卡片（ADR 2.2）：一句话结论 → 可展开的依据 → 一个默认动作。
/// 设计稿：docs/design/mobile-app/screens/01、03、04、05、10。
class CardView extends StatefulWidget {
  const CardView({super.key, required this.card, required this.onDecision, this.large = false, this.onFollowup, this.onOpenRun, this.onChoiceChanged});

  final AppCard card;
  final CardDecisionCallback onDecision;
  final VoidCallback? onFollowup;
  final ValueChanged<String>? onChoiceChanged;

  /// 进 run 视图；在弹出面板里需要先关面板再跳转。为空时直接 push。
  final VoidCallback? onOpenRun;

  /// 「等你」逐张模式里标题用 21px。
  final bool large;

  @override
  State<CardView> createState() => _CardViewState();
}

class _CardViewState extends State<CardView> {
  String? _choice;

  @override
  void initState() {
    super.initState();
    _choice = widget.card.defaultChoice;
  }

  @override
  void didUpdateWidget(CardView old) {
    super.didUpdateWidget(old);
    if (old.card.id != widget.card.id || old.card.updatedAt != widget.card.updatedAt) _choice = widget.card.defaultChoice;
  }

  @override
  Widget build(BuildContext context) {
    final p = context.xw;
    final card = widget.card;
    if (card.isAgentSession) return SessionCard(card: card, onDecision: (action) => widget.onDecision(card, action));
    if (card.kind == CardKind.running && card.intent != 'followup' && !widget.large) {
      final progress = card.progress;
      final count = progress?.total == null ? '' : ' ${progress?.done ?? 0} / ${progress!.total}';
      return Semantics(
        button: card.runRef != null,
        label: tr('m.features.feed.card_view.1'),
        child: InkWell(
          borderRadius: BorderRadius.circular(XwRadius.card),
          onTap: card.runRef == null ? null : () => context.push('/run/${Uri.encodeComponent(card.runRef!.runId)}'),
          child: XwCard(child: Row(children: [
            SizedBox.square(
              dimension: XwSize.touch,
              child: CircularProgressIndicator(value: progress?.fraction, color: p.run, backgroundColor: p.s2),
            ),
            const SizedBox(width: XwSpace.gap),
            Expanded(child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
              Text(card.headline, style: xwText(XwText.body, weight: FontWeight.w700, color: p.tx)),
              Text('${card.runRef?.agent ?? ''} · ${progress?.stage ?? tr('m.features.thread.thread_flow.13')}$count', style: xwText(XwText.sub, color: p.tx2)),
            ])),
          ])),
        ),
      );
    }
    final children = <Widget>[
      Text(card.headline, style: xwText(widget.large ? XwText.hQueue : XwText.h, weight: widget.large ? FontWeight.w800 : FontWeight.w700, color: p.tx, height: 1.4)),
      if (card.selfStart case final assessment?) SelfStartLine(assessment: assessment),
      if (card.previousBody != null)
        Text(card.previousBody!, style: xwText(XwText.sub, color: p.tx3, decoration: TextDecoration.lineThrough)),
      if (card.body != null) _Draft(text: card.body!, mono: card.isAgentPermission),
      if (card.facts != null) _Facts(facts: card.facts!),
      if (card.progress != null) _ProgressView(progress: card.progress!),
      if (card.choices != null)
        _Choices(choices: card.choices!, selected: _choice, onSelect: (id) {
          setState(() => _choice = id);
          widget.onChoiceChanged?.call(id);
        }),
      if (card.evidence != null && card.evidence!.isNotEmpty)
        XwLink(label: tr('m.features.feed.card_view.2'), onTap: () => showEvidenceSheet(context, card)),
      if (card.primary != null && card.secondary.length > 2) ...[
        Row(children: [XwButton(label: card.primary!.label, variant: XwButtonVariant.primary,
          onPressed: () => widget.onDecision(card, card.primary!, choiceId: _choice))]),
        Row(children: _actions(card, includePrimary: false)),
      ] else if (_actions(card).isNotEmpty) Row(children: _actions(card)),
      if (card.followupAvailable == true && widget.onFollowup != null)
        XwLink(label: card.reviewKind == 'acceptance' ? tr('m.features.feed.card_view.3') : tr('m.features.feed.card_view.4'), onTap: widget.onFollowup!),
      if (card.runRef != null)
        XwLink(
          run: true,
          label: card.kind == CardKind.decide && !card.isAgentPermission ? tr('m.features.feed.card_view.5', {'v': card.runRef!.agent}) : tr('m.features.feed.card_view.6', {'v': card.runRef!.agent}),
          onTap: widget.onOpenRun ?? () => context.push('/run/${Uri.encodeComponent(card.runRef!.runId)}'),
        ),
    ];
    return XwCard(
      head: XwCardHead(
        tone: card.tone,
        icon: cardTypeIcon(card),
        label: card.label,
        trailing: card.revisedByUser == true
            ? XwStatusPill(tone: CardTone.xuanwu, label: tr('m.features.feed.card_view.7'))
            : card.source == null
            ? null
            : ConstrainedBox(
                constraints: const BoxConstraints(maxWidth: 140),
                child: Text(card.source!, maxLines: 1, overflow: TextOverflow.ellipsis, style: xwText(XwText.cap, weight: FontWeight.w700, color: p.tx3)),
              ),
      ),
      child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: _gap(children, 12)),
    );
  }

  List<Widget> _actions(AppCard card, {bool includePrimary = true}) {
    final actions = <Widget>[];
    if (includePrimary && card.primary != null) {
      actions.add(XwButton(
        label: card.primary!.label,
        variant: XwButtonVariant.primary,
        onPressed: card.intent == 'delivery_next' && (card.choices?.length ?? 0) > 1 && _choice == null
            ? null
            : () => widget.onDecision(card, card.primary!, choiceId: _choice),
      ));
    }
    for (final action in card.secondary) {
      if (actions.isNotEmpty) actions.add(const SizedBox(width: 8));
      actions.add(XwButton(label: action.label, onPressed: () => widget.onDecision(card, action)));
    }
    return actions;
  }
}

List<Widget> _gap(List<Widget> children, double gap) =>
    [for (var i = 0; i < children.length; i++) ...[if (i > 0) SizedBox(height: gap), children[i]]];

class _Draft extends StatelessWidget {
  const _Draft({required this.text, this.mono = false});
  final String text;

  /// 权限请求里的命令 / 路径用等宽字，与 run 视图一致。
  final bool mono;

  @override
  Widget build(BuildContext context) {
    final p = context.xw;
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 12),
      decoration: BoxDecoration(color: p.s2, borderRadius: BorderRadius.circular(XwRadius.inner)),
      child: mono ? Text(text, style: xwText(XwText.sub, color: p.tx, mono: true)) : XwMarkdown(data: text, fontSize: XwText.body),
    );
  }
}

class _Facts extends StatelessWidget {
  const _Facts({required this.facts});
  final List<Fact> facts;

  @override
  Widget build(BuildContext context) {
    final p = context.xw;
    return Column(children: [
      for (final fact in facts)
        Padding(
          padding: const EdgeInsets.only(bottom: 8),
          child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
            SizedBox(width: 56, child: Text(fact.label, style: xwText(13, weight: FontWeight.w700, color: p.tx3))),
            const SizedBox(width: 12),
            Expanded(child: FactValue(value: fact.value, style: xwText(15, color: p.tx))),
          ]),
        ),
    ]);
  }
}

class _ProgressView extends StatelessWidget {
  const _ProgressView({required this.progress});
  final Progress progress;

  @override
  Widget build(BuildContext context) {
    final p = context.xw;
    Color dot(ProgressStepState s) => switch (s) {
          ProgressStepState.done => p.good,
          ProgressStepState.active => p.run,
          ProgressStepState.pending => p.s2,
          ProgressStepState.failed => p.bad,
        };
    return Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
      ClipRRect(
        borderRadius: BorderRadius.circular(XwRadius.pill),
        child: LinearProgressIndicator(value: progress.fraction, minHeight: 6, backgroundColor: p.s2, color: p.run),
      ),
      const SizedBox(height: 10),
      for (final step in progress.steps ?? [ProgressStep(text: progress.stage, state: ProgressStepState.active)])
        Padding(
          padding: const EdgeInsets.only(bottom: 6),
          child: Row(children: [
            Container(width: 8, height: 8, decoration: BoxDecoration(color: dot(step.state), shape: BoxShape.circle)),
            const SizedBox(width: 10),
            Expanded(
              child: Text(step.text,
                  style: xwText(XwText.sub,
                      weight: step.state == ProgressStepState.active ? FontWeight.w700 : FontWeight.w400,
                      color: step.state == ProgressStepState.active ? p.tx : p.tx2)),
            ),
          ]),
        ),
    ]);
  }
}

class _Choices extends StatelessWidget {
  const _Choices({required this.choices, required this.selected, required this.onSelect});
  final List<CardChoice> choices;
  final String? selected;
  final ValueChanged<String> onSelect;

  @override
  Widget build(BuildContext context) {
    final p = context.xw;
    return Column(children: [
      for (final choice in choices)
        Padding(
          padding: const EdgeInsets.only(bottom: 8),
          child: Material(
            color: p.s2,
            borderRadius: BorderRadius.circular(18),
            child: InkWell(
              borderRadius: BorderRadius.circular(18),
              onTap: () => onSelect(choice.id),
              child: Padding(
                padding: const EdgeInsets.all(14),
                child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
                  Container(
                    width: 22,
                    height: 22,
                    decoration: BoxDecoration(
                      shape: BoxShape.circle,
                      border: Border.all(color: choice.id == selected ? p.spark : p.tx3, width: choice.id == selected ? 7 : 2),
                    ),
                  ),
                  const SizedBox(width: 12),
                  Expanded(
                    child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                      Text(choice.label, style: xwText(15, weight: FontWeight.w700, color: p.tx, height: 1.4)),
                      if (choice.detail != null) Text(choice.detail!, style: xwText(13, color: p.tx2, height: 1.45)),
                    ]),
                  ),
                ]),
              ),
            ),
          ),
        ),
    ]);
  }
}

/// 展开依据的底部面板（设计稿 09）。
Future<void> showEvidenceSheet(BuildContext context, AppCard card) {
  final p = context.xw;
  return showModalBottomSheet<void>(
    context: context,
    isScrollControlled: true,
    backgroundColor: p.s1,
    barrierColor: p.scrim,
    shape: const RoundedRectangleBorder(borderRadius: BorderRadius.vertical(top: Radius.circular(XwRadius.sheet))),
    showDragHandle: true,
    builder: (context) => SafeArea(
      child: Padding(
        padding: const EdgeInsets.fromLTRB(20, 0, 20, 24),
        child: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.start, children: [
          Text(card.label, style: xwText(XwText.cap, weight: FontWeight.w700, color: p.wait)),
          const SizedBox(height: 4),
          Text(tr('m.features.feed.card_view.8'), style: xwText(22, weight: FontWeight.w800, color: p.tx, height: 1.35)),
          const SizedBox(height: 16),
          for (final e in card.evidence ?? const <Evidence>[]) ...[
            Text(e.label, style: xwText(XwText.cap, weight: FontWeight.w700, color: p.tx3)),
            const SizedBox(height: 4),
            Text(e.text, style: xwText(15, color: p.tx)),
            const SizedBox(height: 14),
          ],
        ]),
      ),
    ),
  );
}

class SelfStartLine extends StatelessWidget {
  const SelfStartLine({super.key, required this.assessment});

  final SelfStartAssessment assessment;

  @override
  Widget build(BuildContext context) {
    return Text(
      tr('m.features.feed.card_view.self_start', {
        'name': assistantNameOf(context),
        'score': assessment.score.round(),
        'reason': assessment.reason,
      }),
      style: xwText(XwText.sub, color: context.xw.tx2),
    );
  }
}
