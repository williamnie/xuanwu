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
import 'thread_controls.dart';
import 'thread_dock.dart';
import 'thread_flow.dart';

class ThreadScreen extends ConsumerStatefulWidget {
  const ThreadScreen({super.key, this.initialCardId, this.focusRequest});
  final String? initialCardId;
  final int? focusRequest;
  @override
  ConsumerState<ThreadScreen> createState() => _ThreadScreenState();
}

class _ThreadScreenState extends ConsumerState<ThreadScreen> {
  final _focus = FocusNode();
  String? _expandedCard, _openedCard;
  @override
  void didUpdateWidget(ThreadScreen old) {
    super.didUpdateWidget(old);
    if (widget.initialCardId != old.initialCardId || widget.focusRequest != old.focusRequest) {
      _openedCard = null;
    }
  }

  @override
  void dispose() {
    _focus.dispose();
    super.dispose();
  }

  void _showFlowCard(ThreadController model, String id) {
    if (!model.collapsed) model.toggleCollapsed();
    setState(() => _expandedCard = id);
  }

  Future<void> _directory(ThreadController model) async {
    final selection = await threadSheet<({String id, bool run})>(
      context,
      '等你和在跑',
      (sheet) => ListenableBuilder(
        listenable: model,
        builder: (context, _) => Column(
          children: [
            for (final (index, card) in model.cards.indexed)
              ThreadRow(
                card.shortTitle,
                () => Navigator.pop(sheet, (id: card.id, run: false)),
                subtitle: card.isAgentSession ? card.label : card.displaySource ?? card.label,
                leading: Text('${index + 1}', style: xwText(XwText.sub, color: context.xw.wait)),
              ),
            for (final pending in model.unknown.entries.where((e) => !model.cards.any((c) => c.id == e.key)))
              ThreadRow(
                '上次决定 · ${pending.key}',
                null,
                subtitle: pending.value,
                trailing: ThreadAction(
                  '查一下',
                  model.locked || !model.online ? null : () => model.check(pending.key),
                ),
              ),
            for (final item in model.feed.items.whereType<CardItem>().where(
              (i) => i.card.kind == CardKind.running,
            ))
              ThreadRow(
                item.card.headline,
                () => Navigator.pop(sheet, (id: item.card.id, run: true)),
                subtitle: item.card.progress?.stage ?? '在跑',
                leading: Icon(Icons.timelapse, color: context.xw.run),
              ),
          ],
        ),
      ),
    );
    if (!mounted || selection == null) return;
    if (selection.run) {
      _showFlowCard(model, selection.id);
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
    final result = await threadSheet<String>(
      context,
      '演示故障',
      (sheet) => Column(
        children: [
          for (final e in labels.entries) ThreadRow(e.value, () => Navigator.pop(sheet, e.key.name)),
          ThreadRow(demo.online.value ? '断开连接' : '恢复连接', () => Navigator.pop(sheet, 'connection')),
        ],
      ),
    );
    if (!mounted || result == null) return;
    if (result == 'connection') {
      demo.setOnline(!demo.online.value);
    } else {
      demo.inject(ThreadDemoFault.values.byName(result));
    }
  }

  void _focusNotification(ThreadController model) {
    final id = widget.initialCardId;
    if (id == null || id == _openedCard || model.locked || model.feed.loading || model.feed.error != null) {
      return;
    }
    _openedCard = id;
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (!mounted || widget.initialCardId != id) return;
      final item = model.feed.items.whereType<CardItem>().where((i) => i.card.id == id).firstOrNull;
      if (item?.card.kind == CardKind.decide) {
        model.focusDecision(id);
      } else if (item != null) {
        _showFlowCard(model, id);
      } else {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(
            backgroundColor: context.xw.s2,
            content: Text('这件事已不在当前对话中', style: xwText(XwText.sub, color: context.xw.tx)),
          ),
        );
      }
    });
  }

  Widget _header(ThreadController model) {
    final p = context.xw;
    final status = model.feed.loading
        ? '正在连接电脑'
        : !model.online
        ? '连不上电脑 · 重连中'
        : model.unknown.isNotEmpty
        ? '送达待确认'
        : model.status ?? model.feed.status.stateText ?? '刚汇报完';
    final running = model.feed.items
        .whereType<CardItem>()
        .where((i) => i.card.kind == CardKind.running)
        .length;
    return Row(
      children: [
        if (model.repo case final ThreadDemoRepository repo)
          Tooltip(
            message: '演示故障',
            child: InkWell(
              onTap: () => _faults(repo),
              child: const SizedBox(
                height: XwSize.touch,
                width: 24,
                child: Center(child: XwOrb()),
              ),
            ),
          )
        else
          const XwOrb(),
        const SizedBox(width: 8),
        Text(
          '玄武',
          style: xwText(XwText.h, color: p.tx, weight: FontWeight.w800),
        ),
        const SizedBox(width: 8),
        Expanded(
          child: Text(
            status,
            maxLines: 1,
            overflow: TextOverflow.ellipsis,
            style: xwText(XwText.cap, color: p.tx2),
          ),
        ),
        ConstrainedBox(
          constraints: BoxConstraints(maxWidth: MediaQuery.sizeOf(context).width * .43),
          child: ThreadAction(
            '${model.cards.length} 件等你 · $running 个在跑',
            model.locked ? null : () => _directory(model),
            pill: true,
          ),
        ),
        Tooltip(
          message: '我',
          child: Semantics(
            button: true,
            child: InkWell(
              onTap: () => context.push('/me'),
              borderRadius: BorderRadius.circular(XwRadius.pill),
              child: SizedBox.square(
                dimension: XwSize.touch,
                child: Align(
                  alignment: Alignment.centerRight,
                  child: Icon(Icons.person_outline, color: p.tx),
                ),
              ),
            ),
          ),
        ),
      ],
    );
  }

  @override
  Widget build(BuildContext context) {
    final model = ref.watch(threadControllerProvider);
    return ListenableBuilder(
      listenable: model,
      builder: (context, _) {
        final p = context.xw;
        _focusNotification(model);
        final card = model.current;
        final error =
            model.generalError ??
            model.dismissalError ??
            (card == null && model.feed.error != null ? userFacingError(model.feed.error!) : null);
        return Scaffold(
          body: SafeArea(
            child: Padding(
              padding: const EdgeInsets.symmetric(horizontal: XwSpace.gutter),
              child: Column(
                children: [
                  _header(model),
                  Expanded(
                    child: LayoutBuilder(
                      builder: (context, box) => Column(
                        children: [
                          Expanded(
                            child: ThreadFlow(
                              model: model,
                              expandedRun: _expandedCard,
                              onExpandRun: (id) => setState(() => _expandedCard = id),
                            ),
                          ),
                          if (card != null)
                            ConstrainedBox(
                              constraints: BoxConstraints(
                                maxHeight: (MediaQuery.sizeOf(context).height * .58).clamp(
                                  0.0,
                                  box.maxHeight,
                                ),
                              ),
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
                        ],
                      ),
                    ),
                  ),
                  if (error != null)
                    Text(
                      error,
                      maxLines: 2,
                      overflow: TextOverflow.ellipsis,
                      style: xwText(XwText.sub, color: p.bad),
                    ),
                  if (model.undoCount > 0)
                    XwCard(
                      padding: const EdgeInsets.symmetric(horizontal: XwSpace.gap),
                      child: Row(
                        children: [
                          Expanded(
                            child: Text('已收起 ${model.undoCount} 条', style: xwText(XwText.sub, color: p.tx)),
                          ),
                          ThreadAction('撤销', model.undoDismissals),
                        ],
                      ),
                    ),
                  if (card != null && model.referenced)
                    Row(
                      children: [
                        Expanded(
                          child: Text(
                            model.editing
                                ? (card.canReviseDraft
                                      ? '正在改：${card.label.contains('审查') ? '评论' : '回复'} → ${card.destination ?? card.shortTitle}'
                                      : '你的意见 → ${card.shortTitle}')
                                : '↳ 说的是：${card.shortTitle}',
                            maxLines: 1,
                            overflow: TextOverflow.ellipsis,
                            style: xwText(XwText.cap, color: p.tx2),
                          ),
                        ),
                        IconButton(
                          tooltip: model.editing ? '结束改稿' : '去掉引用',
                          onPressed: model.locked ? null : model.toggleReference,
                          icon: const Icon(Icons.close),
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
                          ? '连上电脑后交给玄武'
                          : model.editing
                          ? (card?.canReviseDraft == true ? '哪里要改？说一句就行' : '你的意见')
                          : model.referenced && card != null
                          ? (card.canReviseDraft
                                ? '说一句怎么改，或问为什么'
                                : card.offers(Decision.requestChanges)
                                ? '有意见直接说'
                                : '问这件事')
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
