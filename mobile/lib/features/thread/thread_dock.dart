import '../feed/card_view.dart' show SelfStartLine;
import 'soul_change_view.dart';
import 'skill_candidate_view.dart';
import 'package:flutter/material.dart';
import 'package:go_router/go_router.dart';

import '../../contract/app_contract.dart';
import '../../design/markdown.dart';
import '../../design/theme.dart';
import '../../design/fact_value.dart';
import '../../design/tokens.g.dart';
import '../../design/widgets.dart';
import '../../state/s6_subject_state.dart';
import '../../state/thread_state.dart';
import 'thread_controls.dart';
import '../../state/assistant_name.dart';
import '../../l10n/l10n.dart';
import 'subject_snooze.dart';

class ThreadDock extends StatefulWidget {
  const ThreadDock({
    super.key,
    required this.model,
    required this.card,
    required this.onEdit,
    required this.onAsk,
    this.inline = false,
    this.staleDraft = false,
  });
  final ThreadController model;
  final AppCard card;
  final VoidCallback onEdit;
  /// 切到对话并带上这件事的引用。
  final VoidCallback onAsk;
  /// 嵌入单信息流或事项抽屉时为 true：无顶部折叠/翻页叠层，高度自然撑开。
  final bool inline;
  /// 关联草稿已过期（主 Pi 正在重写）时锁定主发送动作。
  final bool staleDraft;

  @override
  State<ThreadDock> createState() => _ThreadDockState();
}

class _ThreadDockState extends State<ThreadDock> {
  double _drag = 0;
  bool _soulRejecting = false;
  final _scroll = ScrollController();
  Object? _lastContent;
  @override
  void dispose() {
    _scroll.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final p = context.xw;
    final model = widget.model;
    final card = widget.card;
    final cards = model.cards;
    final time = card.updatedAtTime.toLocal();
    final clock = "${time.hour.toString().padLeft(2, '0')}:${time.minute.toString().padLeft(2, '0')}";
    final n = model.notes(card.id);
    final content = (n.why, n.later, n.revisionError);
    if (_lastContent != null && content != _lastContent) {
      WidgetsBinding.instance.addPostFrameCallback((_) {
        if (mounted && _scroll.hasClients) _scroll.jumpTo(_scroll.position.maxScrollExtent);
      });
    }
    _lastContent = content;
    final index = cards.indexWhere((c) => c.id == card.id);
    final busy = model.locked;
    final unknown = model.unknown[card.id];
    final revisionPending = model.unresolvedRevisions.containsKey(card.id);
    final frozen = busy || unknown != null || revisionPending || widget.staleDraft;
    final stagedChange = !card.canReviseDraft && card.offers(Decision.requestChanges);
    final changeLabel = card.reviewKind != null ? tr('m.features.thread.thread_dock.1') : tr('m.features.thread.thread_dock.2', {'v': assistantNameOf(context)});
    final readOnly = card.sendsMessage && card.destination == null;
    final choice = n.choice ?? card.defaultChoice;
    final canAct = model.canAct && !frozen && !readOnly && ((card.choices ?? []).isEmpty || choice != null);
    void move(int delta) {
      final target = index + delta;
      if (!busy && target >= 0 && target < cards.length) model.select(cards[target].id);
    }

    Widget link(String label, VoidCallback? fn, {Color? color}) => ThreadAction(label, fn, color: color);
    if (!widget.inline && model.collapsed) {
      return XwCard(
        padding: EdgeInsets.zero,
        child: ThreadRow(
          card.shortTitle,
          model.toggleCollapsed,
          trailing: Text('${index + 1} / ${cards.length}  ⌃', style: xwText(XwText.cap, color: p.tx2)),
        ),
      );
    }
    final draft = card.cleanBody;
    final previous = n.undoConsumed ? null : n.undoBody ?? card.previousBody;
    final destination = card.destination;
    final canEdit = card.offers(Decision.requestChanges);

    final String actionLabel;
    if (widget.staleDraft) {
      actionLabel = tr('m.v04.dock.stale_locked');
    } else if (unknown != null || revisionPending) {
      actionLabel = tr('m.features.thread.thread_dock.3');
    } else if (model.success != null) {
      actionLabel = '✓ ${model.success}';
    } else if (busy) {
      actionLabel = model.status?.startsWith('${tr('m.state.thread_state.19')}：') == true ? tr('m.features.thread.thread_dock.4') : tr('m.features.thread.thread_dock.5');
    } else if (choice == null && (card.choices ?? []).isNotEmpty && card.intent == 'watch_pick') {
      actionLabel = tr('m.subject_review.pick_first');
    } else if (n.error != null && n.failedDecision != null) {
      final retryLabel = switch (n.failedDecision) {
        Decision.reject => tr('m.features.thread.thread_dock.6', {'shortTitle': card.shortTitle}),
        Decision.snooze => tr('m.features.thread.thread_dock.7'),
        Decision.requestChanges => changeLabel,
        _ => card.primaryLabel,
      };
      actionLabel = tr('m.features.thread.thread_dock.8', {'retryLabel': retryLabel});
    } else if (stagedChange && (model.editing || n.pendingInstruction != null)) {
      actionLabel = changeLabel;
    } else {
      actionLabel = card.soulChange == null ? card.primaryLabel : tr('m.features.thread.thread_dock.9');
    }
    final VoidCallback? primaryTap;
    if (unknown != null || revisionPending) {
      primaryTap = model.online && !busy ? () => model.check(card.id) : null;
    } else if (!canAct) {
      primaryTap = null;
    } else if (n.failedDecision case final failed?) {
      primaryTap = () => model.act(card, failed, reason: n.failedReason, instruction: n.failedInstruction);
    } else if (stagedChange && (model.editing || n.pendingInstruction != null)) {
      primaryTap = n.pendingInstruction == null
          ? null
          : () => model.act(card, Decision.requestChanges, instruction: n.pendingInstruction);
    } else if (card.isAgentSession) {
      primaryTap = () => context.push('/session/${Uri.encodeComponent(card.subject.id)}');
    } else if (card.primary == null) {
      primaryTap = null;
    } else {
      primaryTap = () => model.act(card, card.primary!.decision);
    }
    // 商量一件事：点哪个就是答了哪个，不用先选再点「回答」。
    final spokenChoices = card.isSpoken && unknown == null && !revisionPending ? card.choices ?? const <CardChoice>[] : const <CardChoice>[];
    final Widget actionable = spokenChoices.isNotEmpty ? Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        for (final c in spokenChoices)
          Padding(
            padding: EdgeInsets.only(top: c == spokenChoices.first ? 0 : 8),
            child: XwButton(
              label: c.label,
              expand: false,
              variant: c == spokenChoices.first ? XwButtonVariant.primary : XwButtonVariant.ghost,
              onPressed: model.canAct && !frozen
                  ? () {
                      model.choose(card, c.id);
                      model.act(card, card.primary!.decision);
                    }
                  : null,
            ),
          ),
      ],
    ) : Row(
      children: [
        Expanded(
          flex: 2,
          child: Opacity(
            opacity: primaryTap == null ? .55 : 1,
            child: XwButton(
              label: actionLabel,
              middleEllipsis: true,
              expand: false,
              variant: card.isAgentPermission || card.isAgentSession
                  ? XwButtonVariant.run
                  : XwButtonVariant.primary,
              onPressed: primaryTap,
            ),
          ),
        ),
        if (canEdit && unknown == null && !revisionPending) ...[
          const SizedBox(width: 8),
          Flexible(
            child: XwButton(
              expand: false,
              label: model.editing
                  ? tr('m.features.thread.thread_dock.10')
                  : stagedChange
                  ? tr('m.features.thread.thread_dock.11')
                  : tr('m.features.thread.thread_dock.12'),
              onPressed: frozen || !model.online
                  ? null
                  : model.editing
                  ? () => model.setEditing(false)
                  : widget.onEdit,
            ),
          ),
        ],
      ],
    );
    Widget chip(String label, VoidCallback action) =>
        ThreadAction(label, model.canAct && !frozen ? action : null, pill: true);
    final secondary = <Widget>[];
    for (final action in card.secondary) {
      switch (action.decision) {
        case Decision.requestChanges:
          break; // 修改入口与主动作并排
        case Decision.reject:
          if (card.reviewKind != null) {
            secondary.add(
              chip(action.label, () async {
                final reason = await threadTextInput(context, tr('m.features.thread.thread_dock.13'), '');
                if (reason != null) await model.act(card, Decision.reject, instruction: reason);
              }),
            );
          } else if (card.isTodo) {
            // 待办不用说原因，也不该再问「记成待办」；带 ignore 是因为 hub 要求有原因。
            secondary.add(chip(tr('m.features.thread.todo_sheet.12'), () => model.act(card, Decision.reject, reason: 'ignore')));
          } else if (card.rejectsWithoutReason) {
            secondary.add(chip(action.label, () => model.act(card, Decision.reject)));
          } else {
            if (card.soulChange != null && !_soulRejecting) {
              secondary.add(chip(tr('m.features.thread.thread_dock.14'), () => setState(() => _soulRejecting = true)));
              break;
            }
            for (final reason in {
              'handled': tr('m.features.thread.thread_dock.15'),
              'ignore': card.isReply ? tr('m.features.thread.thread_dock.16') : tr('m.features.thread.thread_dock.17'),
              'todo': tr('m.features.thread.thread_dock.18'),
            }.entries) {
              secondary.add(chip(reason.value, () => model.act(card, Decision.reject, reason: reason.key)));
            }
          }
        case Decision.snooze:
          secondary.add(chip(tr('m.features.thread.thread_dock.19'), () => model.act(card, Decision.snooze)));
        case Decision.approve:
        case Decision.approveAlways:
          secondary.add(chip(action.label, () => model.act(card, action.decision)));
      }
    }
    if (card.sessionSeenAction case final seen? when !card.offers(Decision.approve)) {
      secondary.add(chip(seen.label, () => model.act(card, seen.decision)));
    }
    final head = XwCardHead(
      inset: XwSpace.gutter,
      tone: widget.staleDraft
          ? CardTone.wait
          : card.isTodo
          ? null
          : card.tone == CardTone.problem
          ? CardTone.problem
          : card.isSpoken
          ? CardTone.xuanwu
          : card.isAgentPermission || card.isAgentSession || card.subject.type == SubjectType.work || card.tone == CardTone.run
          ? CardTone.run
          : card.isSkillCandidate
          ? CardTone.xuanwu
          : CardTone.wait,
      icon: widget.staleDraft ? Icons.sync_problem_rounded : cardTypeIcon(card),
      label: widget.staleDraft
          ? tr('m.v04.drawer.status_stale')
          : (card.isTodo ? tr('m.features.thread.thread_screen.18') : card.label),
      trailing: !widget.inline && cards.length > 1
          ? Padding(
              padding: const EdgeInsets.only(right: _DockHeadOverlay.pagerWidth - XwSpace.gutter),
              child: Text('${index + 1} / ${cards.length}', style: xwText(XwText.cap, color: p.tx3)),
            )
          : null,
    );
    final bodyContent = Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        const SizedBox(height: 10),
        Text.rich(
          TextSpan(
            style: xwText(XwText.cap, color: p.tx3),
            children: [
              TextSpan(text: '$clock  ${card.displaySource ?? ''}'),
              if (card.fact('截止', key: 'due') case final due?)
                TextSpan(
                  text: ' · $due',
                  style: TextStyle(color: p.wait),
                ),
            ],
          ),
        ),
        const SizedBox(height: 8),
        if (card.isSpoken)
          XwMarkdown(data: card.headline)
        else
          Text(
            card.headline,
            style: xwText(XwText.h, color: p.tx, weight: FontWeight.w800),
          ),
        const SizedBox(height: 8),
        if (card.selfStart case final assessment?) ...[
          SelfStartLine(assessment: assessment),
          const SizedBox(height: XwSpace.gap),
        ],
        if (widget.staleDraft) ...[
          Container(
            padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 8),
            decoration: BoxDecoration(color: p.waitSoft, borderRadius: BorderRadius.circular(XwRadius.inner)),
            child: Text(
              tr('m.v04.dock.stale_banner'),
              style: xwText(XwText.cap, color: p.wait, weight: FontWeight.w600),
            ),
          ),
          const SizedBox(height: 8),
        ],
        if (card.soulChange case final change?) SoulChangeView(change: change),
        if (card.isSkillCandidate) SkillCandidateView(card: card),
        if (card.soulChange == null && !card.isSkillCandidate && (draft != null || card.fact('范围', key: 'scope') != null))
          Container(
            padding: const EdgeInsets.all(12),
                          decoration: BoxDecoration(
                            color: p.s2,
                            borderRadius: BorderRadius.circular(XwRadius.inner),
                            border: model.editing ? Border.all(color: p.tx2) : null,
                          ),
                          child: Column(
                            crossAxisAlignment: CrossAxisAlignment.stretch,
                            children: [
                              if (destination != null)
                                Text(
                                  '${card.isReviewIntent ? tr('m.common.draft_comment') : tr('m.common.draft_reply')} → $destination',
                                  style: xwText(XwText.cap, color: p.tx2),
                                ),
                              if (previous != null)
                                Text(
                                  previous,
                                  style: xwText(
                                    XwText.sub,
                                    color: p.tx3,
                                    decoration: TextDecoration.lineThrough,
                                  ),
                                ),
                              InkWell(
                                onTap: card.canReviseDraft && !frozen && model.online
                                    ? () async {
                                        final text = await threadTextInput(context, tr('m.features.thread.thread_dock.23'), draft ?? '');
                                        if (text != null && text != draft) {
                                          await model.revise(card, text, exact: true);
                                        }
                                      }
                                    : null,
                                child: Text(
                                  draft ?? card.fact('范围', key: 'scope')!,
                                  style: xwText(XwText.body, color: p.tx, mono: card.isAgentPermission),
                                ),
                              ),
                              if (previous != null)
                                Wrap(
                                  crossAxisAlignment: WrapCrossAlignment.center,
                                  children: [
                                    Text(tr('m.features.thread.thread_dock.24'), style: xwText(XwText.cap, color: p.tx2)),
                                    link(
                                      tr('m.features.thread.thread_dock.25'),
                                      frozen || !model.online || !card.canReviseDraft
                                          ? null
                                          : () => model.revise(card, previous, undo: true),
                                    ),
                                  ],
                                ),
                            ],
                          ),
                        ),
                      if (cardEvidenceSummary(card) case final summary?) ...[
                        const SizedBox(height: 6),
                        FactValue(
                          label: tr('m.s6.evidence_summary'),
                          value: summary,
                          style: xwText(XwText.sub, color: p.tx2),
                        ),
                      ],
                      for (final fact in card.facts ?? const <Fact>[])
                        if (!const {'short_title', 'receipt', 'scope', 'destination', 'due', 'decision_id', 'decisionId', 'evidence_summary', 'evidenceSummary'}.contains(fact.key) &&
                            !const {'短标题', '回执', '范围', '去向', '截止'}.contains(fact.label))
                          FactValue(label: fact.label, value: fact.value, style: xwText(XwText.sub, color: p.tx2)),
                      if (card.choices case final choices? when !card.isSpoken)
                        for (final c in choices)
                          ThreadRow(
                            c.label,
                            frozen ? null : () => model.choose(card, c.id),
                            subtitle: c.detail,
                            leading: Icon(
                              choice == c.id ? Icons.check_circle : Icons.circle_outlined,
                              color: p.tx2,
                            ),
                          ),
                      if (n.why)
                        for (final e in card.evidence ?? const <Evidence>[])
                          Text('${e.label}  ${e.text}', style: xwText(XwText.cap, color: p.tx2)),
                      if (n.revisionError case final message?)
                        Text(message, style: xwText(XwText.sub, color: p.bad)),
                      if (stagedChange && (model.editing || n.pendingInstruction != null)) ...[
                        if (n.pendingInstruction case final text?)
                          Container(
                            margin: const EdgeInsets.only(top: 8),
                            padding: const EdgeInsets.all(12),
                            decoration: BoxDecoration(
                              color: p.s2,
                              borderRadius: BorderRadius.circular(XwRadius.inner),
                            ),
                            child: Column(
                              crossAxisAlignment: CrossAxisAlignment.stretch,
                              children: [
                                Text(tr('m.features.thread.thread_dock.26'), style: xwText(XwText.cap, color: p.tx2)),
                                Text(text, style: xwText(XwText.body, color: p.tx)),
                              ],
                            ),
                          ),
                        link(tr('m.features.thread.thread_dock.27'), frozen ? null : () => model.clearInstruction(card)),
                      ],
                      if (n.later)
                        Wrap(
                          children: [
                            link(
                              tr('m.features.thread.thread_dock.28'),
                              () => model.deferLocal(card, duration: const Duration(minutes: 15)),
                            ),
                            link(tr('m.features.thread.thread_dock.29'), () => model.deferLocal(card)),
                            if (card.fact('截止', key: 'due') == null)
                              link(tr('m.features.thread.thread_dock.30'), () => model.deferLocal(card, quiet: true)),
                          ],
                        ),
                      Wrap(
                        alignment: WrapAlignment.spaceBetween,
                        children: [
                          link(tr('m.features.thread.thread_dock.31', {'v': assistantNameOf(context)}), frozen || !model.online ? null : widget.onAsk),
                          if (!n.why)
                            link(tr('m.features.thread.thread_dock.32'), frozen ? null : () => model.showWhy(card)),
                          if (card.runRef case final run?)
                            link(
                              tr('m.features.thread.thread_dock.33'),
                              () => context.push('/run/${Uri.encodeComponent(run.runId)}'),
                              color: p.run,
                            ),
                          if (card.isAgentSession)
                            link(
                              tr('m.common.reply'),
                              () => context.push('/session/${Uri.encodeComponent(card.subject.id)}?reply=1'),
                              color: p.run,
                            ),
                          if (card.isSessionApproval)
                            link(
                              tr('m.features.thread.thread_flow.15'),
                              () => context.push('/session/${Uri.encodeComponent(card.subject.id)}'),
                              color: p.run,
                            ),
                          if (card.followupAvailable == true)
                            link(tr('m.features.thread.thread_dock.34'), canAct ? () => model.followup(card) : null),
                        ],
                      ),
                    ],
                  );
    final footer = Column(
      mainAxisSize: MainAxisSize.min,
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        if (!model.online || unknown != null || n.error != null || readOnly)
          Text(
            !model.online ? tr('m.features.thread.thread_dock.35') : unknown ?? n.error ?? tr('m.features.thread.thread_dock.36'),
            maxLines: 2,
            overflow: TextOverflow.ellipsis,
            style: xwText(XwText.cap, color: p.bad),
          ),
        actionable,
        if (secondary.isNotEmpty && unknown == null && !revisionPending)
          Wrap(spacing: 4, children: secondary),
      ],
    );
    if (widget.inline && card.isTodo && unknown == null && !revisionPending && n.error == null) {
      return AnimatedOpacity(
        opacity: model.fading && model.current?.id == card.id ? 0 : 1,
        duration: XwMotion.swipeFade,
        child: XwCard(
          padding: const EdgeInsets.fromLTRB(XwSpace.gutter, 0, XwSpace.gutter, 10),
          head: head,
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              const SizedBox(height: 8),
              Text(
                card.headline,
                maxLines: 2,
                overflow: TextOverflow.ellipsis,
                style: xwText(XwText.body, color: p.tx, weight: FontWeight.w700),
              ),
              const SizedBox(height: 4),
              Text.rich(
                TextSpan(
                  style: xwText(XwText.cap, color: p.tx3),
                  children: [
                    TextSpan(text: '$clock  ${card.displaySource ?? ''}'),
                    if (card.fact('截止', key: 'due') case final due?)
                      TextSpan(text: ' · $due', style: TextStyle(color: p.wait)),
                  ],
                ),
              ),
              const SizedBox(height: 6),
              Wrap(
                spacing: 6,
                runSpacing: 4,
                crossAxisAlignment: WrapCrossAlignment.center,
                children: [
                  if (card.primary != null)
                    ThreadAction(actionLabel, primaryTap, pill: true, color: p.accentInk),
                  ...secondary,
                  link(tr('m.features.thread.thread_dock.31', {'v': assistantNameOf(context)}), frozen || !model.online ? null : widget.onAsk),
                ],
              ),
            ],
          ),
        ),
      );
    }
    if (widget.inline) {
      return AnimatedOpacity(
        opacity: model.fading && model.current?.id == card.id ? 0 : 1,
        duration: XwMotion.swipeFade,
        child: XwCard(
          padding: const EdgeInsets.fromLTRB(XwSpace.gutter, 0, XwSpace.gutter, 12),
          head: head,
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              bodyContent,
              if (model.feed.status.subjectsVersion != null && card.kind == CardKind.decide && !card.isCountdown && model.online)
                SubjectSnooze(cardId: card.id),
              footer,
            ],
          ),
        ),
      );
    }
    return AnimatedOpacity(
      opacity: model.fading ? 0 : 1,
      duration: XwMotion.swipeFade,
      child: GestureDetector(
        onHorizontalDragStart: (_) => _drag = 0,
        onHorizontalDragUpdate: (event) => _drag += event.primaryDelta ?? 0,
        onHorizontalDragEnd: (event) {
          final velocity = event.primaryVelocity ?? 0;
          if (_drag.abs() >= 60 || velocity.abs() > XwSwipe.velocity) move(_drag < 0 ? 1 : -1);
        },
        child: _DockHeadOverlay(
          onCollapse: model.toggleCollapsed,
          onPrevious: !busy && index > 0 ? () => move(-1) : null,
          onNext: !busy && index + 1 < cards.length ? () => move(1) : null,
          paged: cards.length > 1,
          child: XwCard(
            padding: const EdgeInsets.fromLTRB(XwSpace.gutter, 0, XwSpace.gutter, 12),
            flexibleBody: true,
            head: head,
            child: Column(
              mainAxisSize: MainAxisSize.min,
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                Flexible(
                  child: SingleChildScrollView(
                    controller: _scroll,
                    key: PageStorageKey('thread-body-${card.id}'),
                    child: bodyContent,
                  ),
                ),
                if (model.feed.status.subjectsVersion != null && card.kind == CardKind.decide && !card.isCountdown && model.online)
                  SubjectSnooze(cardId: card.id),
                footer,
              ],
            ),
          ),
        ),
      ),
    );
  }
}

/// 停靠卡卡头上的手势层：看得见的卡头只有 [XwCardHead.height] 高，点按区仍是 44（往正文里多伸一点）。
/// 左边点一下收起，右边两个箭头换一件；只有一件时不显示翻页。
class _DockHeadOverlay extends StatelessWidget {
  const _DockHeadOverlay({required this.child, required this.onCollapse, required this.onPrevious, required this.onNext, required this.paged});
  static const double pagerWidth = XwSize.touch * 2;
  final Widget child;
  final VoidCallback onCollapse;
  final VoidCallback? onPrevious, onNext;
  final bool paged;

  @override
  Widget build(BuildContext context) {
    final p = context.xw;
    Widget arrow(IconData icon, String tip, VoidCallback? onTap) => IconButton(
      tooltip: tip,
      onPressed: onTap,
      padding: const EdgeInsets.only(bottom: XwSize.touch - XwCardHead.height),
      constraints: const BoxConstraints.tightFor(width: XwSize.touch, height: XwSize.touch),
      style: const ButtonStyle(tapTargetSize: MaterialTapTargetSize.shrinkWrap),
      iconSize: 20,
      icon: Icon(icon),
    );
    return Stack(
      fit: StackFit.passthrough,
      children: [
        child,
        Positioned(
          top: 0,
          left: 0,
          right: paged ? pagerWidth : 0,
          height: XwSize.touch,
          child: Semantics(
            label: tr('m.features.thread.thread_dock.20'),
            button: true,
            child: GestureDetector(behavior: HitTestBehavior.opaque, onTap: onCollapse),
          ),
        ),
        Positioned(
          top: 5,
          left: 0,
          right: 0,
          child: IgnorePointer(
            child: Center(
              child: Container(
                width: 36,
                height: 4,
                decoration: BoxDecoration(color: p.s3, borderRadius: BorderRadius.circular(XwRadius.pill)),
              ),
            ),
          ),
        ),
        if (paged)
          Positioned(
            top: 0,
            right: 0,
            child: Row(children: [
              arrow(Icons.chevron_left, tr('m.features.thread.thread_dock.21'), onPrevious),
              arrow(Icons.chevron_right, tr('m.features.thread.thread_dock.22'), onNext),
            ]),
          ),
      ],
    );
  }
}
