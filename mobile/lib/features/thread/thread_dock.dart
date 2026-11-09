import 'package:flutter/material.dart';
import 'package:go_router/go_router.dart';

import '../../contract/app_contract.dart';
import '../../design/theme.dart';
import '../../design/tokens.g.dart';
import '../../design/widgets.dart';
import '../../state/thread_state.dart';

class ThreadDock extends StatefulWidget {
  const ThreadDock({super.key, required this.model, required this.card, required this.onEdit});
  final ThreadController model;
  final AppCard card;
  final VoidCallback onEdit;

  @override
  State<ThreadDock> createState() => _ThreadDockState();
}

class _ThreadDockState extends State<ThreadDock> {
  double _drag = 0;
  final _scroll = ScrollController();
  Object? _lastContent;
  @override
  void dispose() {
    _scroll.dispose();
    super.dispose();
  }

  Future<String?> _input(BuildContext context, String title, String value) async {
    var result = value;
    return showDialog<String>(
      context: context,
      builder: (context) => AlertDialog(
        title: Text(title),
        content: TextFormField(
          initialValue: value,
          autofocus: true,
          maxLines: 5,
          maxLength: 3900,
          onChanged: (text) => result = text,
        ),
        actions: [
          TextButton(onPressed: () => Navigator.pop(context), child: const Text('取消')),
          TextButton(
            onPressed: () {
              if (result.trim().isNotEmpty) Navigator.pop(context, result.trim());
            },
            child: const Text('确定'),
          ),
        ],
      ),
    );
  }

  Future<void> _reject(BuildContext context) async {
    final card = widget.card;
    final model = widget.model;
    if (card.isAgentPermission) {
      await model.act(card, Decision.reject);
      return;
    }
    if (card.reviewKind != null) {
      final reason = await _input(context, '拒绝意见', '');
      if (reason != null) await model.act(card, Decision.reject, instruction: reason);
      return;
    }
    final reason = await showModalBottomSheet<String>(
      context: context,
      builder: (context) => SafeArea(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            for (final e in const {'handled': '我已经处理了', 'ignore': '不用管', 'todo': '该当待办'}.entries)
              ListTile(title: Text(e.value), onTap: () => Navigator.pop(context, e.key)),
          ],
        ),
      ),
    );
    if (reason != null) await model.act(card, Decision.reject, reason: reason);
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
    final changeLabel = card.reviewKind != null ? '打回返工' : '提交修改';
    final changeTarget = card.runRef?.agent ?? card.source ?? card.fact('项目') ?? card.shortTitle;
    final readOnly = card.primary?.label == '发送' && card.destination == null;
    final choice = n.choice ?? card.defaultChoice;
    final canAct = model.canAct && !frozen && !readOnly && ((card.choices ?? []).isEmpty || choice != null);
    void move(int delta) {
      final target = index + delta;
      if (!busy && target >= 0 && target < cards.length) model.select(cards[target].id);
    }

    void details() => context.push('/card/${Uri.encodeComponent(card.id)}');
    Widget link(String label, VoidCallback? fn, {Color? color}) => TextButton(
      onPressed: fn,
      style: TextButton.styleFrom(
        foregroundColor: color ?? p.tx2,
        minimumSize: const Size(0, XwSize.touch),
        padding: const EdgeInsets.symmetric(horizontal: 6),
      ),
      child: Text(label, style: xwText(XwText.sub)),
    );
    if (model.collapsed) {
      return ListTile(
        tileColor: p.s1,
        title: Text(card.shortTitle, maxLines: 1, overflow: TextOverflow.ellipsis),
        trailing: Text('${index + 1} / ${cards.length}  ⌃'),
        onTap: model.toggleCollapsed,
      );
    }
    final draft = card.body;
    final previous = n.undoConsumed ? null : n.undoBody ?? card.previousBody;
    final destination = card.destination;
    final canEdit = card.offers(Decision.requestChanges);
    final showSecondary = canEdit || card.offers(Decision.reject);
    final String actionLabel;
    if (unknown != null || revisionPending) {
      actionLabel = '查一下';
    } else if (model.success != null) {
      actionLabel = '✓ ${model.success}';
    } else if (busy) {
      actionLabel = model.status?.startsWith('正在处理：') == true ? '发送中…' : '处理中…';
    } else if (n.error != null && card.primary != null) {
      final retryLabel = switch (n.failedDecision) {
        Decision.reject => '拒绝 · ${card.shortTitle}',
        Decision.snooze => '稍后提醒',
        Decision.requestChanges => '$changeLabel · $changeTarget',
        _ => card.primaryLabel,
      };
      actionLabel = '重试 · $retryLabel';
    } else if (stagedChange && (model.editing || n.pendingInstruction != null)) {
      actionLabel = '$changeLabel · $changeTarget';
    } else {
      actionLabel = card.primaryLabel;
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
    } else if (card.primary == null || card.isAgentSession) {
      primaryTap = details;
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
              expand: false,
              variant: card.isAgentPermission || card.isAgentSession
                  ? XwButtonVariant.run
                  : XwButtonVariant.primary,
              onPressed: primaryTap,
            ),
          ),
        ),
        if (showSecondary && unknown == null && !revisionPending) ...[
          const SizedBox(width: 8),
          Flexible(
            child: XwButton(
              expand: false,
              label: canEdit
                  ? model.editing
                        ? '改好了'
                        : stagedChange
                        ? '写修改意见'
                        : '改一下'
                  : '拒绝',
              onPressed: frozen || !model.online
                  ? null
                  : canEdit
                  ? (model.editing ? () => model.setEditing(false) : widget.onEdit)
                  : model.canAct
                  ? () => _reject(context)
                  : null,
            ),
          ),
        ],
      ],
    );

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
                            TextSpan(text: '$clock  ${card.source ?? ''}'),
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
                      if (draft != null || card.fact('范围') != null)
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
                                        final text = await _input(context, '编辑待发原文', draft ?? '');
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
                          Text('${fact.label} · ${fact.value}', style: xwText(XwText.sub, color: p.tx2)),
                      if (card.choices case final choices?)
                        for (final c in choices)
                          ListTile(
                            selected: choice == c.id,
                            title: Text(c.label),
                            subtitle: c.detail == null ? null : Text(c.detail!),
                            leading: Icon(
                              choice == c.id ? Icons.check_circle : Icons.circle_outlined,
                              color: p.tx2,
                            ),
                            onTap: frozen ? null : () => model.choose(card, c.id),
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
                        Text(
                          card.reviewKind != null ? '提交后将让 agent 按意见返工。' : '提交后电脑可能按已有授权直接执行修改后的提案。',
                          style: xwText(XwText.sub, color: p.wait),
                        ),
                        if (n.pendingInstruction case final text?) Text('待提交意见：$text'),
                        link('取消修改', frozen ? null : () => model.clearInstruction(card)),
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
                            if (card.offers(Decision.snooze))
                              link('让电脑一小时后提醒', canAct ? () => model.act(card, Decision.snooze) : null),
                          ],
                        ),
                      Wrap(
                        alignment: WrapAlignment.spaceBetween,
                        children: [
                          if (!n.why)
                            link('为什么现在叫你', frozen || !model.online ? null : () => model.ask(card, '为什么现在？')),
                          link('稍后再说', frozen ? null : () => model.toggleLater(card)),
                          if (canEdit && card.offers(Decision.reject))
                            PopupMenuButton<String>(
                              tooltip: '其他动作',
                              onSelected: (_) => _reject(context),
                              enabled: canAct,
                              itemBuilder: (_) => [const PopupMenuItem(value: 'reject', child: Text('拒绝'))],
                            ),
                          if (card.runRef case final run? when card.reviewKind != null)
                            link(
                              '看运行详情',
                              () => context.push('/run/${Uri.encodeComponent(run.runId)}'),
                              color: p.run,
                            ),
                          if (card.followupAvailable == true)
                            link('拟合并部署计划', canAct ? () => model.followup(card) : null),
                          if (!card.canReviseDraft &&
                              !card.isAgentPermission &&
                              !card.isAgentSession &&
                              !stagedChange &&
                              (card.runRef != null || card.offers(Decision.approveAlways)))
                            link('查看卡片操作', frozen ? null : details),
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
            ],
          ),
        ),
      ),
    );
  }
}
