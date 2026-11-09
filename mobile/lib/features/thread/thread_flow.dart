import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../contract/app_contract.dart';
import '../../data/hub_client.dart';
import '../../design/markdown.dart';
import '../../design/theme.dart';
import '../../design/tokens.g.dart';
import '../../design/widgets.dart';
import '../../state/feed_state.dart';
import '../../state/thread_state.dart';
import '../feed/brief_card.dart';
import '../feed/session_card.dart' show sessionRelativeTime;
import 'thread_controls.dart';

String _clock(DateTime at) =>
    '${at.hour.toString().padLeft(2, '0')}:${at.minute.toString().padLeft(2, '0')}';

String _when(DateTime at, DateTime? previous, DateTime now) {
  if (DateUtils.isSameDay(at, previous)) return _clock(at);
  final today = DateUtils.dateOnly(now);
  final yesterday = DateTime(today.year, today.month, today.day - 1);
  final day = DateUtils.isSameDay(at, today)
      ? '今天'
      : DateUtils.isSameDay(at, yesterday)
      ? (at.hour >= 18 ? '昨晚' : '昨天')
      : '${at.month}月${at.day}日';
  return '$day ${_clock(at)}';
}

typedef _FlowRow = ({Object item, String? when});

List<_FlowRow> _rows(ThreadController model) {
  // feed 已按时间排序；把本机回执插回相应时间，而不是把它永远钉在新消息之后。
  final rows = <_FlowRow>[];
  DateTime? day, lastMessage;
  var receipt = 0;
  void add(Object item, DateTime timestamp) {
    final at = timestamp.toLocal();
    final newDay = !DateUtils.isSameDay(at, day);
    final messageGap =
        item is MessageItem &&
        lastMessage != null &&
        at.difference(lastMessage!) >= const Duration(minutes: 30);
    rows.add((item: item, when: newDay || messageGap ? _when(at, day, model.now()) : null));
    day = at;
    if (item is MessageItem) lastMessage = at;
  }

  for (final item in model.feed.items) {
    if ((item is CardItem && item.card.kind == CardKind.decide) || model.locallyHidden(item)) continue;
    while (receipt < model.receipts.length &&
        model.receipts[receipt].at.isBefore(item.atTime)) {
      final r = model.receipts[receipt++];
      add(r, r.at);
    }
    add(item, item.atTime);
  }
  for (final r in model.receipts.skip(receipt)) {
    add(r, r.at);
  }
  for (final q in model.queued) {
    rows.add((item: q, when: null));
  }
  return rows.reversed.toList();
}

class ThreadFlow extends ConsumerStatefulWidget {
  const ThreadFlow({
    super.key,
    required this.model,
    required this.expandedRun,
    required this.onExpandRun,
  });
  final ThreadController model;
  final String? expandedRun;
  final ValueChanged<String?> onExpandRun;

  @override
  ConsumerState<ThreadFlow> createState() => _ThreadFlowState();
}

class _ThreadFlowState extends ConsumerState<ThreadFlow> {
  final _scroll = ScrollController(keepScrollOffset: false);
  static const _center = ValueKey('thread-flow-anchor');
  final _expandedReceipts = <ThreadReceipt>{};

  @override
  void didUpdateWidget(ThreadFlow old) {
    super.didUpdateWidget(old);
    if (old.model != widget.model) _expandedReceipts.clear();
    if (old.expandedRun != widget.expandedRun || old.model != widget.model) {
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
    final rows = _rows(model);
    final selected = widget.expandedRun;
    final index = selected == null
        ? -1
        : rows.indexWhere(
            (row) => switch (row.item) {
              CardItem(:final card) =>
                card.id == selected,
              _ => false,
            },
          );
    final pivot = index < 0 ? 0 : index;
    // 把选中的运行卡放在 viewport 的零点。即使它隔着上百条未渲染的消息，
    // 也能按 ID 定位，不用猜行高；前后仍可按原顺序滚动。
    return CustomScrollView(
      controller: _scroll,
      reverse: true,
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
            ? _Bubble(text: item.text)
            : Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  XwMarkdown(data: item.text),
                  for (final link in item.links ?? const <FeedLink>[])
                    ThreadAction(link.label, () => _run(() => ref.read(feedControllerProvider.notifier).undoNote(link.href))),
                ],
              ),
      CardItem(:final card) => _WorkRow(
        card: card,
        expanded: widget.expandedRun == card.id,
        now: model.now(),
        onFollowup: () => _run(() => ref.read(feedControllerProvider.notifier).followup(card)),
        onExpandRun: widget.onExpandRun,
      ),
      ThreadReceipt() => _ReceiptRow(
        receipt: item,
        expanded: _expandedReceipts.contains(item),
        toggle: () => setState(() {
          if (!_expandedReceipts.remove(item)) _expandedReceipts.add(item);
        }),
      ),
      QueuedSpeech() => _Bubble(
        text: item.text,
        status:
            item.problem ??
            (item.target == InputTarget.global
                ? '等待连接 · 对玄武说'
                : '等待连接 · ${item.card?.shortTitle ?? '对玄武说'}'),
      ),
      _ => throw StateError('Unknown thread entry: ${item.runtimeType}'),
    };
    return Padding(
      key: item is FeedItem ? ValueKey(item.id) : ObjectKey(item),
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
          if (item is FeedItem && model.mayDismiss(item) && model.online)
            Dismissible(key: ValueKey('dismiss-${item.id}'), direction: DismissDirection.horizontal,
              background: _swipeBackground(p, Alignment.centerLeft),
              secondaryBackground: _swipeBackground(p, Alignment.centerRight),
              // 由 controller 做乐观移除，避免 Dismissible 动画结束时误删 SSE 换入的新版。
              confirmDismiss: (_) async { model.dismiss(item); return false; },
              child: child)
          else child,
        ],
      ),
    );
  }

  Widget _swipeBackground(XwPalette p, Alignment alignment) => Container(
    alignment: alignment, padding: const EdgeInsets.symmetric(horizontal: XwSpace.gutter),
    decoration: BoxDecoration(color: p.s2, borderRadius: BorderRadius.circular(XwRadius.card)),
    child: Text('收起', style: xwText(XwText.body, color: p.tx2, weight: FontWeight.w700)));
}

class _Bubble extends StatelessWidget {
  const _Bubble({required this.text, this.status});
  final String text;
  final String? status;
  @override
  Widget build(BuildContext context) {
    final p = context.xw;
    return FractionallySizedBox(
      widthFactor: .82,
      alignment: Alignment.centerRight,
      child: Align(
        alignment: Alignment.centerRight,
        child: DecoratedBox(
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
                Text(
                  text,
                  style: xwText(XwText.body, color: p.meTx, height: 1.5),
                ),
              ],
            ),
          ),
        ),
      ),
    );
  }
}

/// 流里一行的标题：去掉 Markdown 标题符号；IDE 自动附带的上下文头不当标题。
String streamTitle(AppCard card) {
  var t = card.headline.replaceFirst(RegExp(r'^#+\s*'), '').trim();
  if (RegExp(r'^(Files mentioned by the user|Context from my IDE|<environment_context>)', caseSensitive: false).hasMatch(t) ||
      t.isEmpty) {
    t = card.isAgentSession ? '${card.sessionProject ?? '桌面'}会话' : card.label;
  }
  return t;
}

class _WorkRow extends StatelessWidget {
  const _WorkRow({
    required this.card,
    required this.expanded, required this.now, required this.onFollowup,
    required this.onExpandRun,
  });
  final AppCard card;
  final DateTime now;
  final VoidCallback onFollowup;
  final bool expanded;
  final ValueChanged<String?> onExpandRun;
  @override
  Widget build(BuildContext context) {
    final p = context.xw;
    final running = card.kind == CardKind.running;
    final progress = card.progress;
    final run = card.runRef;
    final subtitle = running
        ? [
            if (run != null) run.agent,
            switch (progress?.stage ?? card.label) {
              'running' => '在跑',
              'queued' => '排队中',
              final other => other,
            },
          ].join(' · ')
        : card.isAgentSession
            ? [if (card.sessionProject case final project? when project.isNotEmpty) project,
               sessionRelativeTime(card.updatedAtTime, now)].join(' · ')
            : card.displaySource ?? card.label;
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
              onTap: () => onExpandRun(expanded ? null : card.id),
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
                          semanticsLabel: '在跑',
                        ),
                      ),
                    )
                  else
                    Icon(
                      card.isAgentSession
                          ? Icons.forum_outlined
                          : Icons.task_alt_rounded,
                      color: card.isAgentSession ? p.run : p.tx2,
                    ),
                  const SizedBox(width: XwSpace.gap),
                  Expanded(
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Text(
                          streamTitle(card),
                          maxLines: expanded ? 3 : 1,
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
          if (expanded) ...[
            if (card.cleanBody case final body? when body.isNotEmpty) XwMarkdown(data: body),
            for (final e in card.evidence ?? const <Evidence>[])
              Text('${e.label} · ${e.text}', style: xwText(XwText.sub, color: p.tx2)),
            for (final f in card.facts ?? const <Fact>[])
              Text('${f.label} · ${f.value}', style: xwText(XwText.sub, color: p.tx2)),
            if (card.followupAvailable == true) ThreadAction('拟合并部署计划', onFollowup),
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
            if (run != null || card.isAgentSession)
              XwLink(
                run: true,
                label: card.isAgentSession ? '看会话' : '看运行详情',
                onTap: () => context.push(
                  card.isAgentSession
                      ? '/session/${Uri.encodeComponent(card.subject.id)}'
                      : '/run/${Uri.encodeComponent(run!.runId)}',
                ),
              ),
          ],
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
              if (receipt.answers.isNotEmpty)
                Semantics(
                  expanded: expanded,
                  child: ThreadAction('当时的 ${receipt.answers.length} 轮问答 ${expanded ? '⌃' : '›'}', toggle),
                ),
              if (expanded)
                for (final answer in receipt.answers) ...[
                  Text(
                    '你：${answer.question}',
                    style: xwText(XwText.sub, color: p.tx2),
                  ),
                  Text(
                    '玄武：${answer.answer}',
                    style: xwText(XwText.sub, color: p.tx2),
                  ),
                ],
            ],
          ),
        ),
      ],
    );
  }
}
