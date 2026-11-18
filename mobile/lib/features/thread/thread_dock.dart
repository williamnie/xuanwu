import 'soul_change_view.dart';
import 'skill_candidate_view.dart';
import 'package:flutter/material.dart';
import 'package:go_router/go_router.dart';

import '../../contract/app_contract.dart';
import '../../design/theme.dart';
import '../../design/fact_value.dart';
import '../../design/tokens.g.dart';
import '../../design/widgets.dart';
import '../../state/thread_state.dart';
import 'thread_controls.dart';

class ThreadDock extends StatefulWidget {
  const ThreadDock({super.key, required this.model, required this.card, required this.onEdit, required this.onAsk});
  final ThreadController model;
  final AppCard card;
  final VoidCallback onEdit;
  /// 切到对话并带上这件事的引用。
  final VoidCallback onAsk;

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
    final content = (n.answers.length, n.later, n.ambiguous, n.revisionError);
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
    final frozen = busy || unknown != null || revisionPending;
    final stagedChange = !card.canReviseDraft && card.offers(Decision.requestChanges);
    final changeLabel = card.reviewKind != null ? '按意见打回返工' : '把意见交给玄武';
    final readOnly = card.primary?.label == '发送' && card.destination == null;
    final choice = n.choice ?? card.defaultChoice;
    final canAct = model.canAct && !frozen && !readOnly && ((card.choices ?? []).isEmpty || choice != null);
    void move(int delta) {
      final target = index + delta;
      if (!busy && target >= 0 && target < cards.length) model.select(cards[target].id);
    }

    Widget link(String label, VoidCallback? fn, {Color? color}) => ThreadAction(label, fn, color: color);
    if (model.collapsed) {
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
    if (unknown != null || revisionPending) {
      actionLabel = '查一下';
    } else if (model.success != null) {
      actionLabel = '✓ ${model.success}';
    } else if (busy) {
      actionLabel = model.status?.startsWith('正在处理：') == true ? '发送中…' : '处理中…';
    } else if (n.error != null && n.failedDecision != null) {
      final retryLabel = switch (n.failedDecision) {
        Decision.reject => '拒绝 · ${card.shortTitle}',
        Decision.snooze => '稍后提醒',
        Decision.requestChanges => changeLabel,
        _ => card.primaryLabel,
      };
      actionLabel = '重试 · $retryLabel';
    } else if (stagedChange && (model.editing || n.pendingInstruction != null)) {
      actionLabel = changeLabel;
    } else {
      actionLabel = card.soulChange == null ? card.primaryLabel : '批准一次';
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
    final actionable = Row(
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
                  ? '改好了'
                  : stagedChange
                  ? '提意见'
                  : '改一下',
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
                final reason = await threadTextInput(context, '拒绝意见', '');
                if (reason != null) await model.act(card, Decision.reject, instruction: reason);
              }),
            );
          } else if (card.rejectsWithoutReason) {
            secondary.add(chip(action.label, () => model.act(card, Decision.reject)));
          } else {
            if (card.soulChange != null && !_soulRejecting) {
              secondary.add(chip('拒绝', () => setState(() => _soulRejecting = true)));
              break;
            }
            for (final reason in {
              'handled': '我已处理',
              'ignore': card.isReply ? '不用回 · 闲聊或分错了' : '不用做 · 分错了',
              'todo': '记成待办',
            }.entries) {
              secondary.add(chip(reason.value, () => model.act(card, Decision.reject, reason: reason.key)));
            }
          }
        case Decision.snooze:
          secondary.add(chip('稍后', () => model.act(card, Decision.snooze)));
        case Decision.approve:
        case Decision.approveAlways:
          secondary.add(chip(action.label, () => model.act(card, action.decision)));
      }
    }
    if (card.sessionSeenAction case final seen? when !card.offers(Decision.approve)) {
      secondary.add(chip(seen.label, () => model.act(card, seen.decision)));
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
        child: XwCard(
          padding: const EdgeInsets.fromLTRB(16, 0, 16, 12),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Flexible(
                child: SingleChildScrollView(
                  controller: _scroll,
                  key: PageStorageKey('thread-body-${card.id}'),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.stretch,
                    children: [
                      Semantics(
                        label: '收起，先看对话',
                        button: true,
                        child: InkWell(
                          onTap: model.toggleCollapsed,
                          child: SizedBox(
                            height: 24,
                            child: Center(
                              child: Container(
                                width: 36,
                                height: 4,
                                decoration: BoxDecoration(
                                  color: p.s3,
                                  borderRadius: BorderRadius.circular(XwRadius.pill),
                                ),
                              ),
                            ),
                          ),
                        ),
                      ),
                      Row(
                        children: [
                          Flexible(
                            child: FittedBox(
                              fit: BoxFit.scaleDown,
                              child: XwStatusPill(
                                tone: card.isAgentPermission || card.isAgentSession
                                    ? CardTone.run
                                    : card.isSkillCandidate
                                    ? CardTone.xuanwu
                                    : CardTone.wait,
                                label: card.label,
                              ),
                            ),
                          ),
                          const Spacer(),
                          IconButton(
                            tooltip: '上一件',
                            onPressed: !busy && index > 0 ? () => move(-1) : null,
                            icon: const Icon(Icons.chevron_left),
                          ),
                          Text('${index + 1} / ${cards.length}', style: xwText(XwText.cap, color: p.tx3)),
                          IconButton(
                            tooltip: '下一件',
                            onPressed: !busy && index + 1 < cards.length ? () => move(1) : null,
                            icon: const Icon(Icons.chevron_right),
                          ),
                        ],
                      ),
                      Text.rich(
                        TextSpan(
                          style: xwText(XwText.cap, color: p.tx3),
                          children: [
                            TextSpan(text: '$clock  ${card.displaySource ?? ''}'),
                            if (card.fact('截止') case final due?)
                              TextSpan(
                                text: ' · $due',
                                style: TextStyle(color: p.wait),
                              ),
                          ],
                        ),
                      ),
                      const SizedBox(height: 8),
                      Text(
                        card.headline,
                        style: xwText(XwText.h, color: p.tx, weight: FontWeight.w800),
                      ),
                      const SizedBox(height: 8),
                      if (card.soulChange case final change?) SoulChangeView(change: change),
                      if (card.isSkillCandidate) SkillCandidateView(card: card),
                      if (card.soulChange == null && !card.isSkillCandidate && (draft != null || card.fact('范围') != null))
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
                                  '${card.label.contains('审查') ? '拟评论' : '拟回复'} → $destination',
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
                                        final text = await threadTextInput(context, '编辑待发原文', draft ?? '');
                                        if (text != null && text != draft) {
                                          await model.revise(card, text, exact: true);
                                        }
                                      }
                                    : null,
                                child: Text(
                                  draft ?? card.fact('范围')!,
                                  style: xwText(XwText.body, color: p.tx, mono: card.isAgentPermission),
                                ),
                              ),
                              if (previous != null)
                                Wrap(
                                  crossAxisAlignment: WrapCrossAlignment.center,
                                  children: [
                                    Text('已按你说的改 · 还没发', style: xwText(XwText.cap, color: p.tx2)),
                                    link(
                                      '撤销',
                                      frozen || !model.online || !card.canReviseDraft
                                          ? null
                                          : () => model.revise(card, previous, undo: true),
                                    ),
                                  ],
                                ),
                            ],
                          ),
                        ),
                      for (final fact in card.facts ?? const <Fact>[])
                        if (!const {'短标题', '回执', '范围', '去向', '截止'}.contains(fact.label))
                          FactValue(label: fact.label, value: fact.value, style: xwText(XwText.sub, color: p.tx2)),
                      if (card.choices case final choices?)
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
                      for (final qa in n.answers)
                        Padding(
                          padding: const EdgeInsets.only(top: 8),
                          child: Column(
                            crossAxisAlignment: CrossAxisAlignment.start,
                            children: [
                              Text('你：${qa.question}', style: xwText(XwText.sub, color: p.tx2)),
                              Text(
                                '玄武：${qa.answer}',
                                style: xwText(XwText.body, color: qa.failed ? p.bad : p.tx),
                              ),
                              if (qa.failed) link('重试', () => model.ask(card, qa.question, retry: qa)),
                            ],
                          ),
                        ),
                      if (n.why)
                        for (final e in card.evidence ?? const <Evidence>[])
                          if (e.label != '我的理由')
                            Text('${e.label}  ${e.text}', style: xwText(XwText.cap, color: p.tx2)),
                      if (n.ambiguous case final q?) ...[
                        Text('「$q」是要改草稿，还是在问我？'),
                        Wrap(
                          children: [
                            link('改草稿', frozen ? null : () => model.revise(card, q)),
                            link('是在问你', () {
                              model.setEditing(false);
                              model.ask(card, q);
                            }),
                          ],
                        ),
                      ],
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
                                Text('你的意见 · 还没交出去', style: xwText(XwText.cap, color: p.tx2)),
                                Text(text, style: xwText(XwText.body, color: p.tx)),
                              ],
                            ),
                          ),
                        link('不提了', frozen ? null : () => model.clearInstruction(card)),
                      ],
                      if (n.later)
                        Wrap(
                          children: [
                            link(
                              '15 分钟后',
                              () => model.deferLocal(card, duration: const Duration(minutes: 15)),
                            ),
                            link('排到最后', () => model.deferLocal(card)),
                            if (card.fact('截止') == null)
                              link('这类以后不急', () => model.deferLocal(card, quiet: true)),
                          ],
                        ),
                      Wrap(
                        alignment: WrapAlignment.spaceBetween,
                        children: [
                          link('问玄武', frozen || !model.online ? null : widget.onAsk),
                          if (!n.why)
                            link('为什么现在叫你', frozen || !model.online ? null : () => model.ask(card, '为什么现在？')),
                          if (card.runRef case final run?)
                            link(
                              '看运行详情',
                              () => context.push('/run/${Uri.encodeComponent(run.runId)}'),
                              color: p.run,
                            ),
                          if (card.isAgentSession)
                            link(
                              '回复',
                              () => context.push('/session/${Uri.encodeComponent(card.subject.id)}?reply=1'),
                              color: p.run,
                            ),
                          if (card.followupAvailable == true)
                            link('拟合并部署计划', canAct ? () => model.followup(card) : null),
                        ],
                      ),
                    ],
                  ),
                ),
              ),
              if (!model.online || unknown != null || n.error != null || readOnly)
                Text(
                  !model.online ? '连不上电脑，暂时不能提交决定。' : unknown ?? n.error ?? '卡片缺少发送去向，请在电脑核对。',
                  maxLines: 2,
                  overflow: TextOverflow.ellipsis,
                  style: xwText(XwText.cap, color: p.bad),
                ),
              actionable,
              if (secondary.isNotEmpty && unknown == null && !revisionPending)
                Wrap(spacing: 4, children: secondary),
            ],
          ),
        ),
      ),
    );
  }
}
