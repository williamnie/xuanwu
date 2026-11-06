import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../contract/app_contract.dart';
import '../../design/theme.dart';
import '../../design/tokens.g.dart';
import '../../design/widgets.dart';
import '../../state/feed_state.dart';
import 'card_view.dart';

/// App 的唯一主界面：和玄武的一条对话（ADR 2.1，设计稿 01）。
class ConversationScreen extends ConsumerWidget {
  const ConversationScreen({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final p = context.xw;
    final state = ref.watch(feedControllerProvider);
    final controller = ref.read(feedControllerProvider.notifier);
    final visible = state.visible;

    void onDecision(AppCard card, CardAction action, {String? choiceId}) {
      if (action.decision == Decision.requestChanges) {
        // M1：输入框进入「正在改」并带上卡片引用（设计稿 03）。骨架先用对话框收一句话。
        _askRevision(context).then((text) {
          if (text != null && text.isNotEmpty) controller.decide(card, action.decision, instruction: text);
        });
        return;
      }
      controller.decide(card, action.decision, choiceId: choiceId);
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
                Text('玄武', style: xwText(18, weight: FontWeight.w800, color: p.tx, height: 1.2)),
                const SizedBox(width: 10),
                Expanded(
                  child: Text(state.status.stateText ?? '', maxLines: 1, overflow: TextOverflow.ellipsis, style: xwText(13, color: p.tx3)),
                ),
                SizedBox.square(
                  dimension: XwSize.touch,
                  child: IconButton(
                    tooltip: '我',
                    onPressed: () => context.push('/me'),
                    style: IconButton.styleFrom(backgroundColor: p.s2, foregroundColor: p.tx),
                    icon: const Icon(Icons.person_outline_rounded, size: 20),
                  ),
                ),
              ]),
              const SizedBox(height: 12),
              XwFilterBar(selected: state.filter, status: state.status, onChanged: controller.setFilter),
            ]),
          ),
          Expanded(
            child: state.loading
                ? const Center(child: XwOrb(size: 18))
                : visible.isEmpty
                    ? _Empty(filter: state.filter)
                    : ListView.separated(
                        padding: const EdgeInsets.fromLTRB(XwSpace.gutter, 8, XwSpace.gutter, 16),
                        itemCount: visible.length,
                        separatorBuilder: (_, _) => const SizedBox(height: 16),
                        itemBuilder: (context, index) => switch (visible[index]) {
                          MessageItem() && final m => _MessageView(item: m),
                          CardItem(:final card) => CardView(card: card, onDecision: onDecision, large: state.filter == FeedFilter.waiting),
                        },
                      ),
          ),
          if (state.error != null)
            Padding(
              padding: const EdgeInsets.symmetric(horizontal: 16),
              child: Text('${state.error}',style: xwText(XwText.cap, color: p.bad)),
            ),
          Padding(
            padding: const EdgeInsets.fromLTRB(12, 4, 12, 16),
            child: XwComposer(hint: '对玄武说点什么', onSubmit: controller.say),
          ),
        ]),
      ),
    );
  }

  Future<String?> _askRevision(BuildContext context) {
    final text = TextEditingController();
    return showDialog<String>(
      context: context,
      builder: (context) => AlertDialog(
        title: const Text('哪里要改？'),
        content: TextField(controller: text, autofocus: true, decoration: const InputDecoration(hintText: '说一句就行')),
        actions: [
          TextButton(onPressed: () => Navigator.pop(context), child: const Text('取消')),
          TextButton(onPressed: () => Navigator.pop(context, text.text.trim()), child: const Text('改')),
        ],
      ),
    );
  }
}

class _MessageView extends StatelessWidget {
  const _MessageView({required this.item});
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
      Text(item.text, style: xwText(XwText.say, color: p.tx, height: 1.55)),
      for (final link in item.links ?? const <FeedLink>[])
        XwLink(label: link.label, onTap: () {/* M1：xuanwu:// 内部链接路由 */}),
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
      FeedFilter.all => '还没有内容',
      FeedFilter.waiting => '今天的都处理完了',
      FeedFilter.running => '现在没有在跑的任务',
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
