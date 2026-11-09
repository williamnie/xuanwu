import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../contract/app_contract.dart';
import '../../data/thread_demo_repository.dart';
import '../../data/hub_client.dart';
import '../../design/theme.dart';
import '../../design/tokens.g.dart';
import '../../design/widgets.dart';
import '../../state/thread_state.dart';
import '../voice/voice_composer.dart';
import 'thread_dock.dart';
import 'thread_flow.dart';

class ThreadScreen extends ConsumerStatefulWidget {
  const ThreadScreen({super.key, this.initialCardId});
  final String? initialCardId;
  @override
  ConsumerState<ThreadScreen> createState() => _ThreadScreenState();
}

class _ThreadScreenState extends ConsumerState<ThreadScreen> {
  final _focus = FocusNode();
  String? _expandedRun, _openedCard;
  @override
  void dispose() {
    _focus.dispose();
    super.dispose();
  }

  Future<void> _directory(ThreadController model) async {
    final selection = await showModalBottomSheet<({String id, bool run})>(
      context: context,
      isScrollControlled: true,
      useSafeArea: true,
      backgroundColor: context.xw.s1,
      builder: (context) => ListenableBuilder(
        listenable: model,
        builder: (context, _) {
          final running = model.feed.items.whereType<CardItem>().where(
            (i) => i.card.kind == CardKind.running,
          );
          return ConstrainedBox(
            constraints: BoxConstraints(maxHeight: MediaQuery.sizeOf(context).height * .8),
            child: ListView(
              shrinkWrap: true,
              padding: const EdgeInsets.all(XwSpace.gutter),
              children: [
                Text(
                  '${model.cards.length} 件等你',
                  style: xwText(XwText.hQueue, color: context.xw.tx, weight: FontWeight.w700),
                ),
                for (final (index, card) in model.cards.indexed)
                  ListTile(
                    leading: Text('${index + 1}'),
                    title: Text(card.shortTitle),
                    subtitle: Text(card.source ?? card.label),
                    trailing: const Icon(Icons.chevron_right),
                    onTap: () => Navigator.pop(context, (id: card.id, run: false)),
                  ),
                for (final pending in model.unknown.entries.where(
                  (e) => !model.cards.any((c) => c.id == e.key),
                ))
                  ListTile(
                    title: Text('上次决定 · ${pending.key}'),
                    subtitle: Text(pending.value),
                    trailing: TextButton(
                      onPressed: model.locked || !model.online ? null : () => model.check(pending.key),
                      child: const Text('查一下'),
                    ),
                  ),
                for (final item in running)
                  ListTile(
                    leading: Icon(Icons.timelapse, color: context.xw.run),
                    title: Text(item.card.headline),
                    subtitle: Text(item.card.progress?.stage ?? '在跑'),
                    onTap: () => Navigator.pop(context, (id: item.card.id, run: true)),
                  ),
              ],
            ),
          );
        },
      ),
    );
    if (!mounted || selection == null) return;
    if (selection.run) {
      if (!model.collapsed) model.toggleCollapsed();
      setState(() => _expandedRun = selection.id);
    } else {
      model.select(selection.id);
    }
  }

  Future<void> _faults(ThreadDemoRepository demo) async {
    const labels = {
      ThreadDemoFault.sendFailed: '发送失败',
      ThreadDemoFault.deliveryUnknown: '送达待确认',
      ThreadDemoFault.reviseFailed: '改稿失败',
      ThreadDemoFault.questionFailed: '提问失败',
      ThreadDemoFault.unauthorized: '配对失效',
    };
    final result = await showModalBottomSheet<String>(
      context: context,
      builder: (context) => SafeArea(
        child: ListView(
          shrinkWrap: true,
          children: [
            const ListTile(title: Text('演示故障'), subtitle: Text('选择后，下一次对应操作生效。')),
            for (final e in labels.entries)
              ListTile(title: Text(e.value), onTap: () => Navigator.pop(context, e.key.name)),
            ListTile(
              title: Text(demo.online.value ? '断开连接' : '恢复连接'),
              onTap: () => Navigator.pop(context, 'connection'),
            ),
          ],
        ),
      ),
    );
    if (!mounted || result == null) return;
    if (result == 'connection') {
      demo.setOnline(!demo.online.value);
    } else {
      final fault = ThreadDemoFault.values.byName(result);
      demo.inject(fault);
      ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text('下次操作将演示「${labels[fault]}」')));
    }
  }

  @override
  Widget build(BuildContext context) {
    final model = ref.watch(threadControllerProvider);
    return ListenableBuilder(
      listenable: model,
      builder: (context, _) {
        final p = context.xw;
        final target = widget.initialCardId;
        if (target != null &&
            target != _openedCard &&
            !model.locked &&
            model.cards.any((c) => c.id == target)) {
          _openedCard = target;
          WidgetsBinding.instance.addPostFrameCallback((_) {
            if (mounted) model.select(target);
          });
        }
        final card = model.current;
        final running = model.feed.items
            .whereType<CardItem>()
            .where((i) => i.card.kind == CardKind.running)
            .length;
        final status = model.feed.loading
            ? '正在连接电脑'
            : !model.online
            ? '连不上电脑 · 重连中'
            : model.unknown.isNotEmpty
            ? '送达待确认 · 点清单核对'
            : model.status ?? model.feed.status.stateText ?? '刚汇报完';
        return Scaffold(
          body: SafeArea(
            child: Padding(
              padding: const EdgeInsets.symmetric(horizontal: XwSpace.gutter),
              child: Column(
                children: [
                  Row(
                    children: [
                      const XwOrb(),
                      const SizedBox(width: XwSpace.gap),
                      Text(
                        '玄武',
                        style: xwText(XwText.h, color: p.tx, weight: FontWeight.w800),
                      ),
                      const SizedBox(width: 8),
                      Expanded(
                        child: Tooltip(
                          message: status,
                          child: Text(
                            status,
                            maxLines: 2,
                            overflow: TextOverflow.ellipsis,
                            style: xwText(XwText.cap, color: p.tx2),
                          ),
                        ),
                      ),
                      Flexible(
                        flex: 2,
                        child: TextButton(
                          onPressed: model.locked ? null : () => _directory(model),
                          style: TextButton.styleFrom(
                            backgroundColor: p.s1,
                            foregroundColor: p.tx,
                            shape: const StadiumBorder(),
                          ),
                          child: FittedBox(
                            fit: BoxFit.scaleDown,
                            child: Text.rich(
                              TextSpan(
                                children: [
                                  TextSpan(
                                    text: '${model.cards.length} 件等你',
                                    style: xwText(XwText.cap, color: p.wait),
                                  ),
                                  TextSpan(
                                    text: ' · $running 个在跑',
                                    style: xwText(XwText.cap, color: p.run),
                                  ),
                                ],
                              ),
                            ),
                          ),
                        ),
                      ),
                      IconButton(
                        tooltip: '我',
                        onPressed: () => context.push('/me'),
                        icon: const Icon(Icons.person_outline),
                      ),
                    ],
                  ),
                  Expanded(
                    child: LayoutBuilder(
                      builder: (context, box) {
                        final maxDock = (MediaQuery.sizeOf(context).height * .58).clamp(0.0, box.maxHeight);
                        return Column(
                          children: [
                            Expanded(
                              child: ThreadFlow(
                                model: model,
                                expandedRun: _expandedRun,
                                onExpandRun: (id) => setState(() => _expandedRun = id),
                              ),
                            ),
                            if (model.generalError case final message?)
                              Text(message, style: xwText(XwText.sub, color: p.bad)),
                            if (card != null)
                              ConstrainedBox(
                                constraints: BoxConstraints(maxHeight: maxDock),
                                child: ThreadDock(
                                  key: ValueKey(card.id),
                                  model: model,
                                  card: card,
                                  onEdit: () {
                                    model.setEditing(true);
                                    _focus.requestFocus();
                                  },
                                ),
                              ),
                            if (card == null)
                              Padding(
                                padding: const EdgeInsets.all(XwSpace.gap),
                                child: Text(
                                  model.feed.loading
                                      ? '正在读对话…'
                                      : model.feed.error != null
                                      ? userFacingError(model.feed.error!)
                                      : '没有要你定的事。在跑的有结果，我在这条对话里说。',
                                  style: xwText(XwText.sub, color: p.tx2),
                                ),
                              ),
                          ],
                        );
                      },
                    ),
                  ),
                  Row(
                    children: [
                      if (model.repo case final ThreadDemoRepository repo)
                        IconButton(
                          tooltip: '演示故障',
                          icon: const Icon(Icons.tune),
                          onPressed: () => _faults(repo),
                        ),
                      Expanded(
                        child: Text(
                          card == null || !model.referenced
                              ? '对玄武说 · 会记在对话里'
                              : model.editing
                              ? (card.canReviseDraft
                                    ? '正在改：${card.label.contains('审查') ? '评论' : '回复'} → ${card.destination ?? card.shortTitle}'
                                    : '拟修改意见 · 还没提交')
                              : '↳ 说的是：${card.shortTitle}',
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis,
                          style: xwText(XwText.cap, color: p.tx2),
                        ),
                      ),
                      if (card != null)
                        IconButton(
                          tooltip: model.editing
                              ? '结束改稿'
                              : model.referenced
                              ? '去掉引用'
                              : '重新引用',
                          onPressed: model.locked ? null : model.toggleReference,
                          icon: Icon(model.referenced ? Icons.close : Icons.reply),
                        ),
                    ],
                  ),
                  DecoratedBox(
                    decoration: ShapeDecoration(
                      shape: StadiumBorder(side: model.editing ? BorderSide(color: p.tx2) : BorderSide.none),
                    ),
                    position: DecorationPosition.foreground,
                    child: VoiceComposer(
                      key: ValueKey(card?.id),
                      hint: !model.online
                          ? '可以先写，连上电脑后交给玄武'
                          : model.editing
                          ? '哪里要改？说一句就行'
                          : model.referenced && card != null
                          ? '问这件事，比如「为什么现在」'
                          : '对玄武说点什么',
                      focusNode: _focus,
                      enabled: !model.locked,
                      onSubmit: model.submit,
                    ),
                  ),
                  const SizedBox(height: 8),
                ],
              ),
            ),
          ),
        );
      },
    );
  }
}
