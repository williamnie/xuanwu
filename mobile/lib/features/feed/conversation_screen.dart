import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../contract/app_contract.dart';
import '../../data/hub_client.dart' show userFacingError;
import '../../design/theme.dart';
import '../../design/tokens.g.dart';
import '../../design/widgets.dart';
import '../../design/markdown.dart';
import '../../state/feed_state.dart';
import 'card_view.dart';
import 'swipe_card.dart';
import 'delivered_group.dart';
import 'agent_session_digest.dart';
import 'brief_card.dart';
import '../../state/assistant_name.dart';
import '../../l10n/l10n.dart';

/// App 的唯一主界面：和玄武的一条对话（ADR 2.1，设计稿 01）。
class ConversationScreen extends ConsumerStatefulWidget {
  const ConversationScreen({super.key, this.targetCardId});
  final String? targetCardId;

  @override
  ConsumerState<ConversationScreen> createState() => _ConversationScreenState();
}

class _ConversationScreenState extends ConsumerState<ConversationScreen> {
  final _focus = FocusNode();
  AppCard? _revision;
  Decision _composerDecision = Decision.requestChanges;
  int _queueIndex = 0;
  bool _busy = false;
  String? _selectedQueueCard;
  String? _queueChoice;

  @override
  void dispose() { _focus.dispose(); super.dispose(); }

  @override
  Widget build(BuildContext context) {
    final p = context.xw;
    final state = ref.watch(feedControllerProvider);
    final controller = ref.read(feedControllerProvider.notifier);
    final target = widget.targetCardId;
    final targeted = target != null && state.items.any((i) => i is CardItem && i.card.id == target);
    final waiting = !targeted && state.filter == FeedFilter.waiting;
    final allVisible = targeted ? state.items.where((i) => i is CardItem && i.card.id == target).toList() : state.visible;
    final deliveries = !targeted && state.filter == FeedFilter.all
        ? allVisible.whereType<CardItem>().where((i) => i.card.kind == CardKind.delivered && i.card.subject.type == SubjectType.handoff).toList()
        : <CardItem>[];
    deliveries.sort((a, b) => DateTime.parse(a.at).compareTo(DateTime.parse(b.at)));
    final deliveryIds = deliveries.map((i) => i.id).toSet();
    final sessions = !targeted && state.filter == FeedFilter.all
        ? allVisible.whereType<CardItem>().where((i) => i.card.isAgentSession && i.card.kind == CardKind.delivered).toList()
        : <CardItem>[];
    sessions.sort((a, b) => a.atTime.compareTo(b.atTime));
    final sessionIds = sessions.map((i) => i.id).toSet();
    final index = allVisible.isEmpty ? 0 : _queueIndex % allVisible.length;
    final visible = waiting && allVisible.isNotEmpty ? [allVisible[index]]
        : [for (final item in allVisible)
            if ((!deliveryIds.contains(item.id) || item.id == deliveries.last.id) &&
                (!sessionIds.contains(item.id) || item.id == sessions.last.id)) item];
    final queueCard = waiting && visible.isNotEmpty ? (visible.single as CardItem).card : null;
    final queueKey = queueCard == null ? null : '${queueCard.id}-${queueCard.updatedAt}';
    if (_selectedQueueCard != queueKey) {
      _selectedQueueCard = queueKey;
      _queueChoice = queueCard?.defaultChoice;
    }

    Future<bool> onDecision(AppCard card, CardAction action, {String? choiceId, Future<void> Function()? beforeSubmit}) async {
      final decision = action.decision;
      if (_busy) return false;
      if (decision == Decision.requestChanges || (decision == Decision.reject && card.reviewKind != null)) {
        setState(() { _revision = card; _composerDecision = decision; });
        _focus.requestFocus();
        return false;
      }
      setState(() => _busy = true);
      try {
        String? reason;
        // 权限请求和建议卡不问 Inbox 原因；其余拒绝在卡片飞出前确认。
        if (decision == Decision.reject && !card.rejectsWithoutReason) {
          reason = await _rejectReason(context);
          if (reason == null || !mounted) return false;
        }
        await beforeSubmit?.call();
        if (!mounted) return false;
        await controller.decide(card, decision, choiceId: choiceId, reason: reason);
        return true;
      }
      on Object { return false; /* The controller displays the error and handles expired pairing. */ }
      finally { if (mounted) setState(() => _busy = false); }
    }

    Future<void> onSessionsSeen() async {
      if (_busy) return;
      setState(() => _busy = true);
      try {
        // Snapshot the group: SSE may remove cards while the batch is in flight.
        for (final item in sessions.reversed) {
          if (!mounted) break;
          final action = item.card.sessionSeenAction;
          if (action == null) continue;
          try { await controller.decide(item.card, action.decision); }
          on Object { /* The controller displays errors; keep processing the group. */ }
        }
      } finally { if (mounted) setState(() => _busy = false); }
    }

    Widget buildCard(AppCard card) {
      final view = AbsorbPointer(absorbing: _busy, child: CardView(
        key: ValueKey(card.id), card: card, onDecision: onDecision, large: waiting,
        onChoiceChanged: waiting ? (choice) => _queueChoice = choice : null,
        onFollowup: () async {
          if (_busy) return;
          setState(() => _busy = true);
          try { await controller.followup(card); } catch (_) {}
          finally { if (mounted) setState(() => _busy = false); }
        },
      ));
      if (!waiting) return view;
      return SwipeCard(
        key: ValueKey('swipe-${card.id}-${card.updatedAt}'),
        enabled: !_busy && _revision == null,
        primary: card.isAgentSession ? null : card.primary,
        reject: card.isAgentSession ? card.sessionSeenAction : card.secondary.where((a) => a.decision == Decision.reject).firstOrNull,
        onDecision: (action, dismiss) => onDecision(card, action,
          choiceId: _queueChoice, beforeSubmit: dismiss),
        child: view,
      );
    }

    return Scaffold(
      body: SafeArea(
        child: Column(children: [
          Padding(
            padding: const EdgeInsets.fromLTRB(16, 14, 16, 10),
            child: Column(children: [
              Row(children: [
                const XwOrb(),
                const SizedBox(width: 10),
                Text(ref.watch(assistantNameProvider), style: xwText(18, weight: FontWeight.w800, color: p.tx, height: 1.2)),
                const SizedBox(width: 10),
                Expanded(
                  child: Text(waiting && allVisible.isNotEmpty ? tr('m.features.feed.conversation_screen.1', {'v': index + 1, 'length': allVisible.length}) : state.status.stateText ?? '', maxLines: 1, overflow: TextOverflow.ellipsis, style: xwText(13, color: p.tx3)),
                ),
                SizedBox.square(
                  dimension: XwSize.touch,
                  child: IconButton(
                    tooltip: tr('m.features.feed.conversation_screen.2'),
                    onPressed: () => context.push('/me'),
                    style: IconButton.styleFrom(backgroundColor: p.s2, foregroundColor: p.tx),
                    icon: const Icon(Icons.person_outline_rounded, size: 20),
                  ),
                ),
              ]),
              const SizedBox(height: 12),
              if (target != null) TextButton(onPressed: () => context.go('/'), child: Text(targeted ? tr('m.features.feed.conversation_screen.3') : tr('m.features.feed.conversation_screen.4'), style: xwText(XwText.sub, color: p.tx))),
              XwFilterBar(selected: state.filter, status: state.status, onChanged: (filter) { setState(() => _queueIndex = 0); controller.setFilter(filter); }),
            ]),
          ),
          Expanded(
            child: state.loading
                ? const Center(child: XwOrb(size: 18))
                : visible.isEmpty
                    ? _Empty(filter: state.filter)
                    : ListView.separated(
                        padding: const EdgeInsets.fromLTRB(XwSpace.gutter, 8, XwSpace.gutter, 16),
                        // 对话流：打开时停在最新一条（底部），往上滑看更早的。
                        reverse: true,
                        itemCount: visible.length,
                        separatorBuilder: (_, _) => const SizedBox(height: 16),
                        itemBuilder: (context, index) => switch (visible[visible.length - 1 - index]) {
                          BriefItem() && final brief => BriefCard(
                            key: ValueKey(brief.id), brief: brief,
                            reading: state.readingBriefs.contains(brief.briefId),
                            onRead: () async { try { await controller.markBriefRead(brief); } catch (_) {} },
                          ),
                          MessageItem() && final m => _MessageView(item: m, onLink: (href) async { try { await controller.undoNote(href); } catch (_) {} }),
                          CardItem(:final card) => deliveryIds.contains(visible[visible.length - 1 - index].id)
                              ? DeliveredGroup(key: const ValueKey('recent-deliveries'), cards: deliveries.map((i) => i.card).toList(), cardBuilder: buildCard)
                              : sessionIds.contains(visible[visible.length - 1 - index].id)
                              ? AgentSessionDigest(
                                  key: const ValueKey('agent-session-digest'),
                                  cards: sessions.reversed.map((i) => i.card).toList(),
                                  onSeenAll: _busy || !sessions.any((i) => i.card.sessionSeenAction != null) ? null : onSessionsSeen,
                                )
                              : buildCard(card),
                        },
                      ),
          ),
          if (waiting && allVisible.isNotEmpty && _revision == null) ...[
            Text([
              if ((queueCard!.isAgentSession ? queueCard.sessionSeenAction : queueCard.secondary.where((a) => a.decision == Decision.reject).firstOrNull) case final reject?) tr('m.features.feed.conversation_screen.5', {'v': reject.label.trim().isEmpty ? tr('m.features.feed.conversation_screen.22') : reject.label}),
              if (!queueCard.isAgentSession && queueCard.primary != null) tr('m.features.feed.conversation_screen.6', {'v': queueCard.primary!.label}),
            ].join(' · '), style: xwText(XwText.cap, color: p.tx3)),
            Row(mainAxisAlignment: MainAxisAlignment.spaceEvenly, children: [
              TextButton(onPressed: _busy ? null : () => setState(() => _queueIndex = (index - 1 + allVisible.length) % allVisible.length), child: Text(tr('m.features.feed.conversation_screen.7'), style: xwText(XwText.sub, color: p.tx2))),
              TextButton(onPressed: _busy ? null : () => setState(() => _queueIndex = index + 1), child: Text(tr('m.features.feed.conversation_screen.8'), style: xwText(XwText.sub, color: p.tx2))),
            ]),
          ],
          if (_revision != null)
            Padding(padding: const EdgeInsets.symmetric(horizontal: XwSpace.gutter), child: Row(children: [
              Expanded(child: Text(tr('m.features.feed.conversation_screen.9', {'v': _composerDecision == Decision.reject ? tr('m.features.feed.conversation_screen.23') : tr('m.features.feed.conversation_screen.24'), 'v2': _revision!.headline}), maxLines: 1, overflow: TextOverflow.ellipsis, style: xwText(XwText.sub, color: p.tx))),
              IconButton(tooltip: _composerDecision == Decision.reject ? tr('m.features.feed.conversation_screen.10') : tr('m.features.feed.conversation_screen.11'), onPressed: () => setState(() => _revision = null), icon: const Icon(Icons.close)),
            ])),
          if (state.error != null)
            Padding(
              padding: const EdgeInsets.symmetric(horizontal: XwSpace.gutter),
              // 一行短提示，不把原始响应堆在输入框上方；操作失败几秒后自动收起。
              child: Text(userFacingError(state.error!), key: const ValueKey('feed-error'), maxLines: 1, overflow: TextOverflow.ellipsis,
                style: xwText(XwText.cap, color: p.bad)),
            ),
          Padding(
            padding: const EdgeInsets.fromLTRB(12, 4, 12, 16),
            child: XwComposer(
              chat: _revision == null,
              focusNode: _focus, revising: _revision != null,
              hint: _revision == null ? tr('m.features.feed.conversation_screen.12', {'v': ref.watch(assistantNameProvider)}) : _composerDecision == Decision.reject ? tr('m.features.feed.conversation_screen.13') : tr('m.features.feed.conversation_screen.14'),
              onSubmit: (text) async {
                final card = _revision;
                if (card == null) { await controller.say(text); }
                else {
                  await controller.decide(card, _composerDecision, instruction: text);
                  if (mounted) setState(() => _revision = null);
                }
              },
            ),
          ),
        ]),
      ),
    );
  }

  Future<String?> _rejectReason(BuildContext context) => showModalBottomSheet<String>(
    context: context,
    backgroundColor: context.xw.s1,
    shape: const RoundedRectangleBorder(borderRadius: BorderRadius.vertical(top: Radius.circular(XwRadius.sheet))),
    builder: (context) => SafeArea(child: Column(mainAxisSize: MainAxisSize.min, children: [
      for (final reason in {'handled': tr('m.features.feed.conversation_screen.15'), 'ignore': tr('m.features.feed.conversation_screen.16'), 'todo': tr('m.features.feed.conversation_screen.17')}.entries)
        ListTile(title: Text(reason.value, style: xwText(XwText.body, color: context.xw.tx)), onTap: () => Navigator.pop(context, reason.key)),
      TextButton(onPressed: () => Navigator.pop(context), child: Text(tr('m.features.feed.conversation_screen.18'), style: xwText(XwText.sub, color: context.xw.tx2))),
    ])),
  );

}

class _MessageView extends StatelessWidget {
  const _MessageView({required this.item, required this.onLink});
  final ValueChanged<String> onLink;
  final MessageItem item;

  @override
  Widget build(BuildContext context) {
    final p = context.xw;
    if (item.speaker == Speaker.user) {
      return Align(
        alignment: Alignment.centerRight,
        child: Container(
          constraints: const BoxConstraints(maxWidth: 300),
          padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 12),
          decoration: BoxDecoration(
            color: p.me,
            borderRadius: const BorderRadius.only(
              topLeft: Radius.circular(XwRadius.bubble),
              topRight: Radius.circular(XwRadius.bubble),
              bottomLeft: Radius.circular(XwRadius.bubble),
              bottomRight: Radius.circular(XwRadius.bubbleTail),
            ),
          ),
          child: Text(item.text, style: xwText(XwText.body, color: p.meTx)),
        ),
      );
    }
    // 玄武说的话不加气泡（设计规则）。
    return Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
      XwMarkdown(data: item.text),
      for (final link in item.links ?? const <FeedLink>[])
        XwLink(label: link.label, onTap: () => onLink(link.href)),
    ]);
  }
}

class _Empty extends StatelessWidget {
  const _Empty({required this.filter});
  final FeedFilter filter;

  @override
  Widget build(BuildContext context) {
    final p = context.xw;
    final text = switch (filter) {
      FeedFilter.all => tr('m.features.feed.conversation_screen.19'),
      FeedFilter.waiting => tr('m.features.feed.conversation_screen.20'),
      FeedFilter.running => tr('m.features.feed.conversation_screen.21'),
    };
    return Center(
      child: Column(mainAxisSize: MainAxisSize.min, children: [
        const XwOrb(size: 22),
        const SizedBox(height: 28),
        Text(text, style: xwText(22, weight: FontWeight.w800, color: p.tx)),
      ]),
    );
  }
}
