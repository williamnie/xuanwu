import 'reply_activity.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../contract/app_contract.dart';
import '../../data/hub_client.dart';
import '../../design/markdown.dart';
import '../../design/theme.dart';
import '../../design/fact_value.dart';
import '../../design/tokens.g.dart';
import '../../design/widgets.dart';
import '../../state/feed_state.dart';
import '../../state/matter_state.dart';
import '../../state/queued_work.dart';
import '../../state/s6_subject_state.dart';
import '../../state/thread_state.dart';
import '../feed/brief_card.dart';
import '../session/subject_review_sheet.dart';
import '../feed/session_card.dart' show sessionRelativeTime;
import 's6_subject_sheets.dart';
import 'thread_controls.dart';
import 'thread_dock.dart';
import '../../state/assistant_name.dart';
import 'attachment_views.dart';
import '../../l10n/l10n.dart';

String _clock(DateTime at) =>
    '${at.hour.toString().padLeft(2, '0')}:${at.minute.toString().padLeft(2, '0')}';

String _when(DateTime at, DateTime? previous, DateTime now) {
  if (DateUtils.isSameDay(at, previous)) return _clock(at);
  final today = DateUtils.dateOnly(now);
  final yesterday = DateTime(today.year, today.month, today.day - 1);
  final day = DateUtils.isSameDay(at, today)
      ? tr('m.features.thread.thread_flow.1')
      : DateUtils.isSameDay(at, yesterday)
      ? (at.hour >= 18 ? tr('m.features.thread.thread_flow.2') : tr('m.features.thread.thread_flow.3'))
      : tr('m.features.thread.thread_flow.4', {'month': at.month, 'day': at.day});
  return '$day ${_clock(at)}';
}

typedef _FlowRow = ({Object item, String? when});

/// 首页视图模式：stream 为 v0.4.0 0-Tab 单信息流（默认）；feed/chat 保留兼容。
enum ThreadPane { feed, chat, stream }

/// 同一事项冒到流底部后，原旧位置自动折叠成一行轻锚点。
class _CollapsedCardAnchor {
  const _CollapsedCardAnchor(this.cardId, this.title, this.at);
  final String cardId;
  final String title;
  final DateTime at;
}

String _dayLabel(DateTime at, DateTime now) {
  final today = DateUtils.dateOnly(now);
  final yesterday = DateTime(today.year, today.month, today.day - 1);
  return DateUtils.isSameDay(at, yesterday) ? tr('m.features.thread.thread_flow.3') : tr('m.features.thread.thread_flow.4', {'month': at.month, 'day': at.day});
}

/// 对话：时间正序，最新在底部（列表反向渲染）。
List<_FlowRow> _chatRows(ThreadController model) {
  final rows = <_FlowRow>[];
  DateTime? day, lastMessage;
  for (final item in model.feed.items.whereType<MessageItem>()) {
    if (model.locallyHidden(item)) continue;
    final at = item.atTime.toLocal();
    final newDay = !DateUtils.isSameDay(at, day);
    final gap = lastMessage != null && at.difference(lastMessage) >= const Duration(minutes: 30);
    rows.add((item: item, when: newDay || gap ? _when(at, day, model.now()) : null));
    day = at;
    lastMessage = at;
  }
  for (final q in model.queued) {
    rows.add((item: q, when: null));
  }
  return rows.reversed.toList();
}

class _SessionGroup {
  _SessionGroup(this.project);
  final String project;
  final sessions = <CardItem>[];
}

class _RunningGroup {
  _RunningGroup(this.items);
  final List<CardItem> items;
}

/// 动态：会话在问你的在最前，其次在跑，其余按新到旧；今天不加分隔，更早的按天加「昨天」「11月7日」。
List<_FlowRow> _feedRows(ThreadController model) {
  int lane(Object item) => switch (item) {
    CardItem(:final card) when card.kind == CardKind.decide && card.isAgentSession => 3,
    CardItem(:final card) when card.kind == CardKind.running => card.isQueued ? 1 : 2,
    _ => 0,
  };
  final entries = <(Object, DateTime)>[
    for (final item in model.feed.items)
      if (item is! MessageItem &&
          !(item is CardItem && item.card.kind == CardKind.decide && !item.card.isAgentSession) &&
          !model.locallyHidden(item))
        (item, item.atTime.toLocal()),
    for (final r in model.receipts) (r, r.at.toLocal()),
  ];
  entries.sort((a, b) {
    final order = lane(b.$1) - lane(a.$1);
    return order != 0 ? order : b.$2.compareTo(a.$2);
  });
  final groups = <String, _SessionGroup>{};
  final grouped = <(Object, DateTime)>[];
  for (final entry in entries) {
    final item = entry.$1;
    if (item is CardItem && item.card.isAgentSession && item.card.kind == CardKind.delivered) {
      final project = item.card.sessionProject;
      final label = project == null || project.isEmpty ? tr('m.features.thread.thread_flow.5') : project;
      final group = groups.putIfAbsent(label, () {
        final group = _SessionGroup(label);
        grouped.add((group, entry.$2));
        return group;
      });
      group.sessions.add(item);
    } else {
      grouped.add(entry);
    }
  }
  final now = model.now();
  DateTime day = now;
  return [
    for (final (item, at) in grouped)
      (
        item: item,
        when: lane(item) == 0 && !DateUtils.isSameDay(at, day) ? _dayLabel(day = at, now) : null,
      ),
  ];
}

/// 0-Tab 统一单信息流：消息、简报、待决活卡、在跑/交付卡、代发回执、普通回执按时间正序融合（最新在底部，列表反向渲染）。
List<_FlowRow> _streamRows(
  ThreadController model,
  Map<String, DateTime> firstSeenAt,
  List<FactNoticeEntry> factNotices,
) {
  final rawEntries = <(Object, DateTime)>[];
  final visibleRunning = <CardItem>[];
  final completedSessionsByProject = <String, List<CardItem>>{};
  for (final item in model.feed.items) {
    if (model.locallyHidden(item) ||
        (item is CardItem && (item.card.isCountdown || model.isSupersededDecision(item.card)))) {
      continue;
    }
    if (item is CardItem && item.card.kind == CardKind.running) {
      visibleRunning.add(item);
      continue;
    }
    if (item is CardItem && item.card.isAgentSession && item.card.kind == CardKind.delivered) {
      final project = item.card.sessionProject;
      final label = project == null || project.isEmpty ? tr('m.features.thread.thread_flow.5') : project;
      (completedSessionsByProject[label] ??= <CardItem>[]).add(item);
      continue;
    }
    final at = item.atTime.toLocal();
    if (item is CardItem && item.card.kind == CardKind.decide && !item.card.isAgentSession) {
      final first = firstSeenAt.putIfAbsent(item.card.id, () => at);
      if (at.difference(first) >= const Duration(minutes: 1)) {
        rawEntries.add((_CollapsedCardAnchor(item.card.id, item.card.shortTitle, first), first));
      }
    }
    rawEntries.add((item, at));
  }
  // 3 项及以上后台在跑卡在单流中收拢成单行可展开摘要，避免常驻卡淹没对话。
  if (visibleRunning.length >= 3) {
    visibleRunning.sort((a, b) => b.atTime.compareTo(a.atTime));
    rawEntries.add((_RunningGroup(visibleRunning), visibleRunning.first.atTime.toLocal()));
  } else {
    for (final item in visibleRunning) rawEntries.add((item, item.atTime.toLocal()));
  }
  // 同项目 2 个及以上已完成的 Agent 会话合并成一组，减少流内常驻卡。
  for (final entry in completedSessionsByProject.entries) {
    final list = entry.value..sort((a, b) => b.atTime.compareTo(a.atTime));
    if (list.length >= 2) {
      final group = _SessionGroup(entry.key)..sessions.addAll(list);
      rawEntries.add((group, list.first.atTime.toLocal()));
    } else {
      rawEntries.add((list.single, list.single.atTime.toLocal()));
    }
  }
  for (final notice in factNotices) {
    rawEntries.add((notice, notice.at.toLocal()));
  }
  for (final r in model.receipts) {
    rawEntries.add((r, r.at.toLocal()));
  }
  rawEntries.sort((a, b) {
    final time = a.$2.compareTo(b.$2);
    if (time != 0) return time;
    final ia = a.$1;
    final ib = b.$1;
    if (ia is FeedItem && ib is FeedItem) return compareFeedItems(ia, ib);
    return 0;
  });

  // 自己电脑上的会话跑完了也在这里占一行：中心只给停下两分钟、还没人接着说的。
  final entries = [...rawEntries];
  for (final q in model.queued) {
    entries.add((q, model.now()));
  }

  final rows = <_FlowRow>[];
  DateTime? day, lastAt;
  for (final (item, at) in entries) {
    final newDay = !DateUtils.isSameDay(at, day);
    final gap = lastAt != null && at.difference(lastAt) >= const Duration(minutes: 30);
    rows.add((item: item, when: newDay || gap ? _when(at, day, model.now()) : null));
    day = at;
    lastAt = at;
  }
  return rows.reversed.toList();
}

class ThreadFlow extends ConsumerStatefulWidget {
  const ThreadFlow({
    super.key,
    required this.model,
    required this.pane,
    this.expanded = const {},
    this.focusId,
    this.onToggle,
    this.onEditCard,
    this.onAskCard,
    this.onSpeak,
    this.speakingMessageId,
    this.onJumpToCard,
    this.onCorrectFactNotice,
    this.scrollToBottomSeq = 0,
  });
  final ThreadController model;
  final ThreadPane pane;
  /// 动态里展开的卡片；展开一张不收起其他的。
  final Set<String> expanded;
  /// 推送或清单定位到的卡片，放在视口零点。
  final String? focusId;
  final ValueChanged<String>? onToggle;
  final ValueChanged<AppCard>? onEditCard;
  final ValueChanged<AppCard>? onAskCard;
  final void Function(String messageId, String text)? onSpeak;
  final String? speakingMessageId;
  final ValueChanged<String>? onJumpToCard;
  final ValueChanged<FactNoticeEntry>? onCorrectFactNotice;
  final int scrollToBottomSeq;

  @override
  ConsumerState<ThreadFlow> createState() => _ThreadFlowState();
}

class _ThreadFlowState extends ConsumerState<ThreadFlow> {
  final _scroll = ScrollController(keepScrollOffset: false);
  static const _center = ValueKey('thread-flow-anchor');
  final _expandedReceipts = <ThreadReceipt>{};
  final _firstSeenAt = <String, DateTime>{};

  @override
  void didUpdateWidget(ThreadFlow old) {
    super.didUpdateWidget(old);
    if (old.model != widget.model) {
      _expandedReceipts.clear();
      _firstSeenAt.clear();
    }
    if (old.focusId != widget.focusId || old.model != widget.model || old.scrollToBottomSeq != widget.scrollToBottomSeq) {
      WidgetsBinding.instance.addPostFrameCallback((_) {
        if (mounted && _scroll.hasClients) _scroll.jumpTo(0);
      });
    }
  }

  @override
  void dispose() {
    _scroll.dispose();
    super.dispose();
  }

  Future<void> _run(Future<void> Function() operation) async {
    try {
      await operation();
    } catch (error) {
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(SnackBar(
          backgroundColor: context.xw.s2,
          shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(XwRadius.inner)),
          behavior: SnackBarBehavior.floating,
          content: Text(userFacingError(error), style: xwText(XwText.sub, color: context.xw.tx)),
        ));
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    final model = widget.model;
    final reverseList = widget.pane == ThreadPane.chat || widget.pane == ThreadPane.stream;
    final factNotices = ref.watch(matterListControllerProvider).factNotices;
    final rows = switch (widget.pane) {
      ThreadPane.chat => _chatRows(model),
      ThreadPane.stream => _streamRows(model, _firstSeenAt, factNotices),
      ThreadPane.feed => _feedRows(model),
    };
    if (rows.isEmpty) {
      return Center(
        child: Text(
          reverseList ? tr('m.features.thread.thread_flow.6', {'v': assistantNameOf(context)}) : tr('m.features.thread.thread_flow.7'),
          style: xwText(XwText.sub, color: context.xw.tx3),
        ),
      );
    }
    final selected = widget.focusId;
    final index = selected == null
        ? -1
        : rows.indexWhere(
            (row) => switch (row.item) {
              CardItem(:final card) =>
                card.id == selected,
              BriefItem(:final id) => id == selected,
              _ => false,
            },
          );
    final pivot = index < 0 ? 0 : index;
    // 把选中的运行卡放在 viewport 的零点。即使它隔着上百条未渲染的消息，
    // 也能按 ID 定位，不用猜行高；前后仍可按原顺序滚动。
    return CustomScrollView(
      controller: _scroll,
      reverse: reverseList,
      center: _center,
      slivers: [
        if (pivot > 0)
          SliverList.builder(
            itemCount: pivot,
            itemBuilder: (_, i) => _row(rows[pivot - i - 1]),
          ),
        SliverList.builder(
          key: _center,
          itemCount: rows.length - pivot,
          itemBuilder: (_, i) => _row(rows[pivot + i]),
        ),
      ],
    );
  }

  Widget _row(_FlowRow row) {
    final item = row.item;
    final model = widget.model;
    final p = context.xw;
    final child = switch (item) {
      BriefItem() => BriefCard(
        key: ValueKey(item.id),
        brief: item,
        reading: model.feed.readingBriefs.contains(item.briefId),
        onRead: () => _run(
          () => ref.read(feedControllerProvider.notifier).markBriefRead(item),
        ),
      ),
      MessageItem() =>
        item.speaker == Speaker.user
            ? _Bubble(text: item.text, status: item.about == null ? null : tr('m.features.thread.thread_flow.8', {'v': item.about!.title}), attachments: item.attachments)
            : Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  ReplyActivity(
                    key: ValueKey('activity:${item.id}'),
                    tools: item.tools,
                    running: model.feed.liveReplies.contains(item.id),
                    text: item.text,
                  ),
                  if (item.text.isNotEmpty) XwMarkdown(data: item.text),
                  if (item.text.isNotEmpty && widget.onSpeak != null)
                    Align(
                      alignment: Alignment.centerLeft,
                      child: InkWell(
                        borderRadius: BorderRadius.circular(XwRadius.pill),
                        onTap: () => widget.onSpeak!(item.id, item.text),
                        child: Padding(
                          padding: const EdgeInsets.symmetric(horizontal: 4, vertical: 6),
                          child: Row(
                            mainAxisSize: MainAxisSize.min,
                            children: [
                              Icon(
                                widget.speakingMessageId == item.id ? Icons.stop_circle_outlined : Icons.volume_up_outlined,
                                size: 16,
                                color: widget.speakingMessageId == item.id ? p.accentInk : p.tx3,
                              ),
                              const SizedBox(width: 4),
                              Text(
                                widget.speakingMessageId == item.id ? tr('m.v04.flow.stop_speak') : tr('m.v04.flow.speak'),
                                style: xwText(XwText.cap, color: widget.speakingMessageId == item.id ? p.accentInk : p.tx3),
                              ),
                            ],
                          ),
                        ),
                      ),
                    ),
                  for (final link in item.links ?? const <FeedLink>[])
                    ThreadAction(link.label, () => _run(() => ref.read(feedControllerProvider.notifier).undoNote(link.href))),
                ],
              ),
      CardItem() when widget.pane == ThreadPane.stream && item.card.kind == CardKind.decide && !item.card.isAgentSession =>
        ThreadDock(
          key: ValueKey('stream-decide-${item.card.id}'),
          model: model,
          card: item.card,
          inline: true,
          staleDraft: ref.watch(matterListControllerProvider).isCardStale(item.card),
          onEdit: () => widget.onEditCard?.call(item.card),
          onAsk: () => widget.onAskCard?.call(item.card),
        ),
      CardItem() => _work(item),
      _CollapsedCardAnchor() => InkWell(
        borderRadius: BorderRadius.circular(XwRadius.inner),
        onTap: () {
          widget.onJumpToCard?.call(item.cardId);
          if (_scroll.hasClients) {
            _scroll.animateTo(0, duration: const Duration(milliseconds: 260), curve: Curves.easeOutCubic);
          }
        },
        child: Container(
          padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
          decoration: BoxDecoration(
            color: p.s1,
            borderRadius: BorderRadius.circular(XwRadius.inner),
            border: Border.all(color: p.s3),
          ),
          child: Row(
            children: [
              Icon(Icons.history_rounded, size: 16, color: p.tx3),
              const SizedBox(width: 8),
              Expanded(
                child: Text(
                  item.title,
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: xwText(XwText.cap, color: p.tx2),
                ),
              ),
              const SizedBox(width: 8),
              Text(tr('m.v04.flow.updated_below'), style: xwText(XwText.cap, color: p.accentInk, weight: FontWeight.w600)),
            ],
          ),
        ),
      ),
      _RunningGroup() => _RunningTasksGroup(
        group: item,
        expanded: widget.expanded.contains('group:running'),
        toggle: () => widget.onToggle?.call('group:running'),
        buildItem: _work,
      ),
      _SessionGroup() => _ProjectSessions(
        group: item,
        expanded: widget.expanded.contains('group:${item.project}'),
        now: model.now(),
        toggle: () => widget.onToggle?.call('group:${item.project}'),
        dismissible: _dismissible,
      ),
      ThreadReceipt() => _ReceiptRow(
        receipt: item,
        expanded: _expandedReceipts.contains(item),
        toggle: () => setState(() {
          if (!_expandedReceipts.remove(item)) _expandedReceipts.add(item);
        }),
      ),
      FactNoticeEntry() => Container(
        key: ValueKey('fact-notice-${item.matterId}-${item.proposalId}'),
        padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
        decoration: BoxDecoration(
          color: p.s1,
          borderRadius: BorderRadius.circular(XwRadius.inner),
          border: Border.all(color: p.s2),
        ),
        child: Row(
          crossAxisAlignment: CrossAxisAlignment.center,
          children: [
            Icon(Icons.send_rounded, size: 15, color: p.tx3),
            const SizedBox(width: 8),
            Expanded(
              child: Text(
                tr('m.v04.fact_notice.sent', {'text': item.text}),
                style: xwText(XwText.sub, color: p.tx),
              ),
            ),
            const SizedBox(width: 8),
            ThreadAction(
              item.corrected ? tr('m.v04.fact_notice.corrected') : tr('m.v04.fact_notice.correct'),
              item.corrected || item.proposalId.isEmpty || widget.onCorrectFactNotice == null
                  ? null
                  : () => widget.onCorrectFactNotice!(item),
            ),
          ],
        ),
      ),
      QueuedSpeech() => _Bubble(
        text: item.text,
        status:
            item.problem ??
            (item.target == InputTarget.global
                ? tr('m.features.thread.thread_flow.9', {'v': assistantNameOf(context)})
                : tr('m.features.thread.thread_flow.10', {'v': item.card?.shortTitle ?? tr('m.features.thread.thread_flow.19', {'v': assistantNameOf(context)})})),
      ),
      _ => throw StateError('Unknown thread entry: ${item.runtimeType}'),
    };
    return Padding(
      key: item is FeedItem
          ? ValueKey(item.id)
          : item is _RunningGroup
          ? const ValueKey('group:running')
          : item is _SessionGroup
          ? ValueKey('group:${item.project}')
          : ObjectKey(item),
      padding: const EdgeInsets.symmetric(vertical: XwSpace.gap / 2),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          if (row.when case final stamp?)
            Padding(
              padding: const EdgeInsets.only(bottom: XwSpace.gap),
              child: Text(
                stamp,
                textAlign: TextAlign.center,
                style: xwText(
                  XwText.cap,
                  color: p.tx3,
                  weight: FontWeight.w700,
                ),
              ),
            ),
          if (item is FeedItem) _dismissible(item, child) else child,
        ],
      ),
    );
  }

  Widget _dismissible(FeedItem item, Widget child) {
    final model = widget.model;
    if (!model.mayDismiss(item) || !model.online) return child;
    return Dismissible(
      key: ValueKey('dismiss-${item.id}'),
      background: _swipeBackground(context.xw, Alignment.centerLeft),
      secondaryBackground: _swipeBackground(context.xw, Alignment.centerRight),
      confirmDismiss: (_) async {
        model.dismiss(item);
        return false;
      },
      child: child,
    );
  }

  Widget _work(CardItem item) {
    final model = widget.model;
    final card = item.card;
    final canCorrect = model.feed.status.subjectsVersion != null &&
        canCorrectSessionCard(card) &&
        ref.watch(s6SubjectActionsProvider) != null &&
        model.online &&
        !model.locked;
    return _WorkRow(
      card: card,
      expanded: widget.expanded.contains(card.id),
      now: model.now(),
      onFollowup: () => _run(() => ref.read(feedControllerProvider.notifier).followup(card)),
      onDeployment: model.online && !model.locked && card.kind == CardKind.delivered && card.primary?.decision == Decision.approve
          ? (choiceId) => model.prepareDelivery(card, choiceId)
          : null,
      onToggle: () => widget.onToggle?.call(card.id),
      onDismiss: model.mayDismiss(item) && model.online && !model.locked ? () => model.dismiss(item) : null,
      onCorrectSession: canCorrect
          ? () => showSessionCorrectionSheet(
                context,
                card,
                onCorrected: () => ref.read(feedControllerProvider.notifier).removeAcknowledgedCard(item),
              )
          : null,
    );
  }

  Widget _swipeBackground(XwPalette p, Alignment alignment) => Container(
    alignment: alignment, padding: const EdgeInsets.symmetric(horizontal: XwSpace.gutter),
    decoration: BoxDecoration(color: p.s2, borderRadius: BorderRadius.circular(XwRadius.card)),
    child: Text(tr('m.features.thread.thread_flow.11'), style: xwText(XwText.body, color: p.tx2, weight: FontWeight.w700)));
}

class _Bubble extends StatelessWidget {
  const _Bubble({required this.text, this.status, this.attachments = const []});
  final String text;
  final String? status;
  final List<AppAttachment> attachments;
  @override
  Widget build(BuildContext context) {
    final p = context.xw;
    final bubble = DecoratedBox(
      decoration: BoxDecoration(
        color: p.me,
        borderRadius: const BorderRadius.only(
          topLeft: Radius.circular(XwRadius.bubble),
          topRight: Radius.circular(XwRadius.bubble),
          bottomLeft: Radius.circular(XwRadius.bubble),
          bottomRight: Radius.circular(XwRadius.bubbleTail),
        ),
      ),
      child: Padding(
        padding: const EdgeInsets.symmetric(
          horizontal: XwSpace.gutter,
          vertical: XwSpace.gap / 2,
        ),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            if (status != null)
              Text(status!, style: xwText(XwText.cap, color: p.meTx)),
            if (text.isNotEmpty)
              Text(
                text,
                style: xwText(XwText.body, color: p.meTx, height: 1.5),
              ),
          ],
        ),
      ),
    );
    // 附件放在气泡上方、靠右，直接在页面底色上，夜晨两套主题都一致（设计 31）。
    return FractionallySizedBox(
      widthFactor: .82,
      alignment: Alignment.centerRight,
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.end,
        mainAxisSize: MainAxisSize.min,
        children: [
          if (attachments.isNotEmpty) MessageAttachments(attachments: attachments),
          if (attachments.isNotEmpty && (text.isNotEmpty || status != null)) const SizedBox(height: 6),
          if (text.isNotEmpty || status != null) Align(alignment: Alignment.centerRight, child: bubble),
        ],
      ),
    );
  }
}

/// 流里一行的标题：去掉 Markdown 标题符号；IDE 自动附带的上下文头不当标题。
String streamTitle(AppCard card) {
  var t = card.headline.replaceFirst(RegExp(r'^#+\s*'), '').trim();
  if (RegExp(r'^(Files mentioned by the user|Context from my IDE|<environment_context>)', caseSensitive: false).hasMatch(t) ||
      t.isEmpty) {
    t = card.isAgentSession ? tr('m.features.thread.thread_flow.12', {'v': card.sessionProject ?? tr('m.features.thread.thread_flow.20')}) : card.label;
  }
  return t;
}

class _WorkRow extends StatelessWidget {
  const _WorkRow({
    required this.card,
    required this.expanded, required this.now, required this.onFollowup, this.onDeployment,
    required this.onToggle,
    this.onDismiss,
    this.onCorrectSession,
  });
  final AppCard card;
  final DateTime now;
  final VoidCallback onFollowup;
  final ValueChanged<String?>? onDeployment;
  final bool expanded;
  final VoidCallback onToggle;
  final VoidCallback? onDismiss;
  final VoidCallback? onCorrectSession;
  @override
  Widget build(BuildContext context) {
    final p = context.xw;
    final running = card.kind == CardKind.running;
    final progress = card.progress;
    final run = card.runRef;
    final subtitle = running
        ? [
            if (run != null) run.agent,
            switch (card.isQueued ? card.label : progress?.stage ?? card.label) {
              'running' => tr('m.features.thread.thread_flow.13'),
              'queued' => tr('m.common.queued'),
              final other => other,
            },
          ].join(' · ')
        : card.isAgentSession
            ? [if (card.sessionProject case final project? when project.isNotEmpty) project,
               sessionRelativeTime(card.updatedAtTime, now)].join(' · ')
            : card.kind == CardKind.delivered
            ? [card.label, ?card.displaySource, sessionRelativeTime(card.updatedAtTime, now)].join(' · ')
            : card.displaySource ?? card.label;
    final question = card.isAgentSession && card.kind == CardKind.decide;
    if (question) {
      final body = card.cleanBody ?? '';
      final extraFacts = [
        for (final f in card.facts ?? const <Fact>[])
          if (f.key != 'project' && f.label != '项目') f,
      ];
      final hasExtra =
          (card.evidence?.isNotEmpty ?? false) ||
          extraFacts.isNotEmpty ||
          card.followupAvailable == true ||
          body.length > 120 ||
          body.contains('\n');
      final sessionPath = '/session/${Uri.encodeComponent(card.subject.id)}';
      return XwCard(
        head: XwCardHead(
          tone: CardTone.wait,
          icon: Icons.help_outline_rounded,
          label: tr('m.v04.session_card.asking'),
          trailing: Text(
            subtitle,
            maxLines: 1,
            overflow: TextOverflow.ellipsis,
            style: xwText(XwText.cap, color: p.tx3),
          ),
        ),
        padding: const EdgeInsets.fromLTRB(XwSpace.cardPad, XwSpace.gap / 2, XwSpace.cardPad, XwSpace.gap / 2),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            InkWell(
              onTap: () => context.push(sessionPath),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Row(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Expanded(
                        child: Text(
                          streamTitle(card),
                          maxLines: expanded ? 3 : 2,
                          overflow: TextOverflow.ellipsis,
                          style: xwText(XwText.sub, color: p.tx, weight: FontWeight.w600),
                        ),
                      ),
                      if (hasExtra)
                        InkWell(
                          onTap: onToggle,
                          borderRadius: BorderRadius.circular(XwRadius.pill),
                          child: Padding(
                            padding: const EdgeInsets.only(left: 8),
                            child: Icon(
                              expanded ? Icons.expand_less_rounded : Icons.expand_more_rounded,
                              color: p.tx3,
                            ),
                          ),
                        ),
                    ],
                  ),
                  if (body.isNotEmpty) ...[
                    const SizedBox(height: 6),
                    if (expanded || !hasExtra)
                      XwMarkdown(data: body)
                    else
                      Text(
                        body,
                        maxLines: 2,
                        overflow: TextOverflow.ellipsis,
                        style: xwText(XwText.sub, color: p.tx2),
                      ),
                  ],
                  if (expanded) ...[
                    for (final e in card.evidence ?? const <Evidence>[])
                      Text('${e.label} · ${e.text}', style: xwText(XwText.sub, color: p.tx2)),
                    for (final f in extraFacts)
                      FactValue(label: f.label, value: f.value, style: xwText(XwText.sub, color: p.tx2)),
                  ],
                ],
              ),
            ),
            const SizedBox(height: 4),
            Wrap(
              spacing: XwSpace.gap,
              crossAxisAlignment: WrapCrossAlignment.center,
              children: [
                XwLink(
                  run: true,
                  label: tr('m.common.reply'),
                  onTap: () => context.push('$sessionPath?reply=1'),
                ),
                ThreadAction(tr('m.features.thread.thread_flow.17'), onDismiss),
                if (onCorrectSession != null)
                  ThreadAction(tr('m.s6.session_correct_btn'), onCorrectSession),
              ],
            ),
          ],
        ),
      );
    }
    return XwCard(
      padding: const EdgeInsets.symmetric(
        horizontal: XwSpace.cardPad,
        vertical: XwSpace.gap / 2,
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Semantics(
            button: true,
            expanded: expanded,
            child: InkWell(
              onTap: onToggle,
              child: Row(
                children: [
                  if (running)
                    SizedBox.square(
                      dimension: XwText.h + 4,
                      child: ExcludeSemantics(
                        excluding: progress?.fraction == null,
                        child: CircularProgressIndicator(
                          value: (progress?.fraction ?? .5)
                              .clamp(0.0, 1.0)
                              .toDouble(),
                          color: p.run,
                          backgroundColor: p.runSoft,
                          semanticsLabel: tr('m.features.thread.thread_flow.13'),
                        ),
                      ),
                    )
                  else
                    Icon(
                      question
                          ? Icons.help_outline_rounded
                          : card.isAgentSession
                          ? Icons.forum_outlined
                          : Icons.task_alt_rounded,
                      color: question ? p.wait : card.isAgentSession ? p.run : p.tx2,
                    ),
                  const SizedBox(width: XwSpace.gap),
                  Expanded(
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Text(
                          streamTitle(card),
                          maxLines: expanded ? 3 : question ? 2 : 1,
                          overflow: TextOverflow.ellipsis,
                          style: xwText(XwText.sub, color: p.tx, weight: FontWeight.w600),
                        ),
                        Text(
                          subtitle,
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis,
                          style: xwText(XwText.cap, color: p.tx3),
                        ),
                      ],
                    ),
                  ),
                  Icon(expanded ? Icons.expand_less_rounded : Icons.expand_more_rounded, color: p.tx3),
                ],
              ),
            ),
          ),
          if (card.cleanBody case final String questionText when question && !expanded && questionText.isNotEmpty)
            Text(
              questionText,
              maxLines: 2,
              overflow: TextOverflow.ellipsis,
              style: xwText(XwText.sub, color: p.tx2),
            ),
          if (expanded) ...[
            if (card.cleanBody case final body? when body.isNotEmpty) XwMarkdown(data: body),
            for (final e in card.evidence ?? const <Evidence>[])
              Text('${e.label} · ${e.text}', style: xwText(XwText.sub, color: p.tx2)),
            for (final f in card.facts ?? const <Fact>[])
              FactValue(label: f.label, value: f.value, style: xwText(XwText.sub, color: p.tx2)),
            if (card.primary case final primary? when card.kind == CardKind.delivered && primary.decision == Decision.approve)
              Padding(
                padding: const EdgeInsets.only(top: XwSpace.gap),
                child: Wrap(
                  spacing: XwSpace.gap,
                  runSpacing: XwSpace.gap,
                  children: [
                    if (card.choices case final choices? when choices.length > 1)
                      for (final choice in choices)
                        XwButton(label: choice.label, expand: false, onPressed: onDeployment == null ? null : () => onDeployment!(choice.id))
                    else
                      XwButton(label: primary.label, expand: false, onPressed: onDeployment == null ? null : () => onDeployment!(null)),
                  ],
                ),
              ),
            if (card.followupAvailable == true)
              Padding(
                padding: const EdgeInsets.only(top: XwSpace.gap),
                child: Align(
                  alignment: Alignment.centerLeft,
                  child: XwButton(label: tr('m.features.thread.thread_flow.14'), expand: false, onPressed: onFollowup),
                ),
              ),
            const SizedBox(height: XwSpace.gap),
            for (final step
                in (progress?.steps ?? const <ProgressStep>[]).reversed
                    .take(3)
                    .toList()
                    .reversed)
              Text(
                step.text,
                style: xwText(XwText.sub, color: p.tx2, height: 1.55),
              ),
            if (card.isAgentSession && card.kind == CardKind.delivered && card.subject.id.startsWith('session:'))
              Wrap(spacing: XwSpace.gap, children: [
                for (final mode in [SessionAction.watch, SessionAction.takeover])
                  XwLink(run: true, label: tr('m.subject_review.${mode.name}'),
                    onTap: () => showSubjectReview(context, card.subject.id, initial: mode)),
                if (onCorrectSession != null)
                  ThreadAction(tr('m.s6.session_correct_btn'), onCorrectSession),
              ])
            else if (onCorrectSession != null)
              Align(
                alignment: Alignment.centerLeft,
                child: ThreadAction(tr('m.s6.session_correct_btn'), onCorrectSession),
              ),
            if (run != null || card.isAgentSession)
              XwLink(
                run: true,
                label: card.isAgentSession ? tr('m.features.thread.thread_flow.15') : tr('m.features.thread.thread_flow.16'),
                onTap: () => context.push(
                  card.isAgentSession
                      ? '/session/${Uri.encodeComponent(card.subject.id)}'
                      : '/run/${Uri.encodeComponent(run!.runId)}',
                ),
              ),
          ],
          if (question)
            Row(
              children: [
                XwLink(
                  run: true,
                  label: tr('m.common.reply'),
                  onTap: () => context.push('/session/${Uri.encodeComponent(card.subject.id)}?reply=1'),
                ),
                const SizedBox(width: XwSpace.gap),
                ThreadAction(tr('m.features.thread.thread_flow.17'), onDismiss),
              ],
            ),
        ],
      ),
    );
  }
}

class _ReceiptRow extends StatelessWidget {
  const _ReceiptRow({
    required this.receipt,
    required this.expanded,
    required this.toggle,
  });
  final ThreadReceipt receipt;
  final bool expanded;
  final VoidCallback toggle;
  @override
  Widget build(BuildContext context) {
    final p = context.xw;
    return Row(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Icon(Icons.check_circle_outline_rounded, color: p.good, size: XwText.h),
        const SizedBox(width: XwSpace.gap / 2),
        Expanded(
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Wrap(
                spacing: XwSpace.gap / 2,
                crossAxisAlignment: WrapCrossAlignment.center,
                children: [
                  Text(
                    _clock(receipt.at.toLocal()),
                    style: xwText(XwText.cap, color: p.tx3, mono: true),
                  ),
                  Text(
                    receipt.title,
                    maxLines: expanded ? null : 1,
                    overflow: expanded ? null : TextOverflow.ellipsis,
                    style: xwText(XwText.sub, color: p.tx2),
                  ),
                ],
              ),
              if (receipt.body case final body?)
                GestureDetector(
                  onTap: toggle,
                  child: Text(
                    '“$body”',
                    maxLines: expanded ? null : 2,
                    overflow: expanded ? null : TextOverflow.ellipsis,
                    style: xwText(XwText.sub, color: p.tx3),
                  ),
                ),
            ],
          ),
        ),
      ],
    );
  }
}

class _ProjectSessions extends StatelessWidget {
  const _ProjectSessions({
    required this.group,
    required this.expanded,
    required this.now,
    required this.toggle,
    required this.dismissible,
  });

  final _SessionGroup group;
  final bool expanded;
  final DateTime now;
  final VoidCallback toggle;
  final Widget Function(FeedItem, Widget) dismissible;

  @override
  Widget build(BuildContext context) {
    final p = context.xw;
    return XwCard(
      padding: const EdgeInsets.symmetric(horizontal: XwSpace.cardPad, vertical: XwSpace.gap / 2),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Semantics(
            button: true,
            expanded: expanded,
            child: InkWell(
              onTap: toggle,
              child: ConstrainedBox(
                constraints: const BoxConstraints(minHeight: XwSize.touch),
                child: Row(
                  children: [
                    Icon(Icons.folder_outlined, color: p.run),
                    const SizedBox(width: XwSpace.gap),
                    Expanded(
                      child: Text(
                        group.project,
                        maxLines: 2,
                        overflow: TextOverflow.ellipsis,
                        style: xwText(XwText.sub, color: p.tx, weight: FontWeight.w600),
                      ),
                    ),
                    const SizedBox(width: XwSpace.gap),
                    Text(tr('m.features.thread.thread_flow.18', {'length': group.sessions.length}), style: xwText(XwText.cap, color: p.tx2)),
                    Icon(
                      expanded ? Icons.expand_less_rounded : Icons.expand_more_rounded,
                      color: p.tx3,
                    ),
                  ],
                ),
              ),
            ),
          ),
          if (expanded)
            for (final item in group.sessions)
              dismissible(
                item,
                Semantics(
                  button: true,
                  child: InkWell(
                    onTap: () =>
                        context.push('/session/${Uri.encodeComponent(item.card.subject.id)}'),
                    child: ConstrainedBox(
                      constraints: const BoxConstraints(minHeight: XwSize.touch),
                      child: Row(
                        children: [
                          Expanded(
                            child: Text(
                              streamTitle(item.card),
                              maxLines: 2,
                              overflow: TextOverflow.ellipsis,
                              style: xwText(XwText.sub, color: p.tx),
                            ),
                          ),
                          const SizedBox(width: XwSpace.gap),
                          Text(
                            sessionRelativeTime(item.card.updatedAtTime, now),
                            style: xwText(XwText.cap, color: p.tx3),
                          ),
                          if (item.card.subject.id.startsWith('session:'))
                            IconButton(
                              tooltip: tr('m.subject_review.title'),
                              icon: Icon(Icons.fact_check_outlined, color: p.run),
                              onPressed: () => showSubjectReview(context, item.card.subject.id),
                            )
                          else
                            Icon(Icons.chevron_right_rounded, size: XwText.h, color: p.tx3),
                        ],
                      ),
                    ),
                  ),
                ),
              ),
        ],
      ),
    );
  }
}

class _RunningTasksGroup extends StatelessWidget {
  const _RunningTasksGroup({
    required this.group,
    required this.expanded,
    required this.toggle,
    required this.buildItem,
  });

  final _RunningGroup group;
  final bool expanded;
  final VoidCallback toggle;
  final Widget Function(CardItem) buildItem;

  @override
  Widget build(BuildContext context) {
    final p = context.xw;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        XwCard(
          key: const ValueKey('stream-running-group'),
          padding: const EdgeInsets.symmetric(horizontal: XwSpace.cardPad, vertical: XwSpace.gap / 2),
          child: Semantics(
            button: true,
            expanded: expanded,
            child: InkWell(
              onTap: toggle,
              child: ConstrainedBox(
                constraints: const BoxConstraints(minHeight: XwSize.touch),
                child: Row(
                  children: [
                    Icon(Icons.sync_rounded, size: 18, color: p.run),
                    const SizedBox(width: XwSpace.gap),
                    Expanded(
                      child: Text(
                        tr('m.s6.running_group_title', {'n': group.items.length}),
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                        style: xwText(XwText.sub, color: p.tx, weight: FontWeight.w600),
                      ),
                    ),
                    Icon(
                      expanded ? Icons.expand_less_rounded : Icons.expand_more_rounded,
                      color: p.tx3,
                    ),
                  ],
                ),
              ),
            ),
          ),
        ),
        if (expanded) ...[
          const SizedBox(height: XwSpace.gap / 2),
          for (final item in group.items) ...[
            buildItem(item),
            const SizedBox(height: XwSpace.gap / 2),
          ],
        ],
      ],
    );
  }
}
