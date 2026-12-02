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
import '../../state/queued_work.dart';
import '../../state/todo_state.dart';
import 'attachment_views.dart';
import 'thread_controls.dart';
import 'thread_dock.dart';
import 'thread_flow.dart';
import 'todo_sheet.dart';
import '../../state/assistant_name.dart';
import '../../l10n/l10n.dart';

class ThreadScreen extends ConsumerStatefulWidget {
  const ThreadScreen({super.key, this.initialCardId, this.focusRequest, this.openedSessionId, this.openChat = false});
  final String? initialCardId;
  final int? focusRequest;
  final String? openedSessionId;
  final bool openChat;
  @override
  ConsumerState<ThreadScreen> createState() => _ThreadScreenState();
}

class _ThreadScreenState extends ConsumerState<ThreadScreen> {
  final _focus = FocusNode();
  final _expanded = <String>{};
  String? _focusCard, _openedCard, _seenReply, _toastedReply;
  int _shownErrorSeq = 0;
  Object? _shownFeedError;
  late var _pane = widget.openChat ? ThreadPane.chat : ThreadPane.feed;

  @override
  void didUpdateWidget(ThreadScreen old) {
    super.didUpdateWidget(old);
    if (widget.openChat && (!old.openChat || widget.focusRequest != old.focusRequest)) {
      _pane = ThreadPane.chat;
    }
    if (widget.initialCardId != old.initialCardId || widget.focusRequest != old.focusRequest) {
      _openedCard = null;
    }
  }

  String? _latestReply(ThreadController model) =>
      model.feed.items.whereType<MessageItem>().where((m) => m.speaker == Speaker.xuanwu).lastOrNull?.id;

  void _openPane(ThreadController model, ThreadPane pane) {
    // 从 Tab 栏进对话就是对玄武说话；只有卡片上的入口才带引用。
    if (pane == ThreadPane.chat && _pane != pane && !model.editing) model.refer(false);
    if (pane == ThreadPane.chat) ScaffoldMessenger.maybeOf(context)?.hideCurrentSnackBar();
    setState(() => _pane = pane);
  }

  void _toChat(VoidCallback prepare) {
    prepare();
    setState(() => _pane = ThreadPane.chat);
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (mounted) _focus.requestFocus();
    });
  }

  @override
  void dispose() {
    _focus.dispose();
    super.dispose();
  }

  void _showFlowCard(ThreadController model, String id) {
    if (!model.collapsed) model.toggleCollapsed();
    setState(() {
      _pane = ThreadPane.feed;
      _expanded.add(id);
      _focusCard = id;
    });
  }

  Future<void> _directory(ThreadController model) async {
    final selection = await threadSheet<({String id, bool run})>(
      context,
      tr('m.features.thread.thread_screen.1'),
      (sheet) => ListenableBuilder(
        listenable: model,
        builder: (context, _) => Column(
          children: [
            for (final (index, card) in model.decisions.indexed)
              ThreadRow(
                card.shortTitle,
                () => Navigator.pop(sheet, (id: card.id, run: false)),
                subtitle: card.isAgentSession ? card.label : card.displaySource ?? card.label,
                leading: Text('${index + 1}', style: xwText(XwText.sub, color: context.xw.wait)),
              ),
            for (final item in model.questions)
              ThreadRow(
                item.card.headline,
                () => Navigator.pop(sheet, (id: item.card.id, run: true)),
                subtitle: [item.card.label, ?item.card.sessionProject].join(' · '),
                leading: Icon(Icons.help_outline_rounded, color: context.xw.wait),
              ),
            for (final pending in model.unknown.entries.where((e) => !model.cards.any((c) => c.id == e.key)))
              ThreadRow(
                tr('m.features.thread.thread_screen.2', {'key': pending.key}),
                null,
                subtitle: pending.value,
                trailing: ThreadAction(tr('m.features.thread.thread_screen.3'), model.locked || !model.online ? null : () => model.check(pending.key)),
              ),
            for (final item in runningWorkItems(model.feed.items))
              ThreadRow(
                item.card.headline,
                () => Navigator.pop(sheet, (id: item.card.id, run: true)),
                subtitle: item.card.isQueued ? item.card.label : item.card.progress?.stage ?? tr('m.features.thread.thread_screen.4'),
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
      setState(() => _pane = ThreadPane.feed);
    }
  }

  Future<void> _todos(ThreadController model) async {
    final cardId = await showTodoSheet(context, ref);
    if (!mounted || cardId == null) return;
    if (model.cards.any((card) => card.id == cardId)) {
      model.select(cardId);
      setState(() => _pane = ThreadPane.feed);
    } else {
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(
          backgroundColor: context.xw.s2,
          content: Text(tr('m.features.thread.thread_screen.5'), style: xwText(XwText.sub, color: context.xw.tx)),
        ),
      );
    }
  }

  Future<void> _faults(ThreadDemoRepository demo) async {
    final labels = {
      ThreadDemoFault.sendFailed: tr('m.features.thread.thread_screen.6'),
      ThreadDemoFault.deliveryUnknown: tr('m.features.thread.thread_screen.7'),
      ThreadDemoFault.reviseFailed: tr('m.features.thread.thread_screen.8'),
      ThreadDemoFault.unauthorized: tr('m.features.thread.thread_screen.9'),
    };
    final result = await threadSheet<String>(
      context,
      tr('m.features.thread.thread_screen.10'),
      (sheet) => Column(
        children: [
          for (final e in labels.entries) ThreadRow(e.value, () => Navigator.pop(sheet, e.key.name)),
          ThreadRow(demo.online.value ? tr('m.features.thread.thread_screen.11') : tr('m.features.thread.thread_screen.12'), () => Navigator.pop(sheet, 'connection')),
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
      setState(() => _pane = ThreadPane.feed);
      if (item?.card.kind == CardKind.decide && item?.card.isAgentSession != true) {
        model.focusDecision(id);
      } else if (item != null) {
        _showFlowCard(model, id);
      } else if (model.feed.items.whereType<BriefItem>().any((brief) => brief.id == id)) {
        _showFlowCard(model, id);
      } else {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(
            backgroundColor: context.xw.s2,
            content: Text(tr('m.features.thread.thread_screen.13'), style: xwText(XwText.sub, color: context.xw.tx)),
          ),
        );
      }
    });
  }

  Widget _header(ThreadController model) {
    final p = context.xw;
    final status = model.feed.loading
        ? tr('m.features.thread.thread_screen.14')
        : !model.online
        ? tr('m.features.thread.thread_screen.15')
        : model.unknown.isNotEmpty
        ? tr('m.features.thread.thread_screen.7')
        : model.status ?? model.feed.status.stateText ?? tr('m.features.thread.thread_screen.16');
    final queued = model.feed.status.queued ?? 0;
    final todos = model.feed.status.todos ?? 0;
    final running = model.feed.status.queued != null
        ? model.feed.status.running
        : runningWorkItems(model.feed.items).length;
    return Row(
      children: [
        if (model.repo case final ThreadDemoRepository repo)
          Tooltip(
            message: tr('m.features.thread.thread_screen.10'),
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
          ref.watch(assistantNameProvider),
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
          constraints: BoxConstraints(maxWidth: MediaQuery.sizeOf(context).width * (queued > 0 ? .55 : .43)),
          child: ThreadAction(
            tr('m.features.thread.thread_screen.17', {'waiting': model.waiting, 'running': running, 'v': queued > 0 ? tr('m.features.thread.thread_screen.37', {'queued': queued}) : ''}),
            model.locked ? null : () => _directory(model),
            pill: true,
          ),
        ),
        if (ref.watch(todoApiProvider) != null)
          Tooltip(
            message: tr('m.features.thread.thread_screen.18'),
            child: Semantics(
              button: true,
              label: todos > 0 ? tr('m.features.thread.thread_screen.39', {'todos': todos}) : tr('m.features.thread.thread_screen.18'),
              excludeSemantics: true,
              onTap: model.locked ? null : () => _todos(model),
              child: InkWell(
                onTap: model.locked ? null : () => _todos(model),
                borderRadius: BorderRadius.circular(XwRadius.pill),
                child: SizedBox.square(
                  dimension: XwSize.touch,
                  child: Stack(
                    alignment: Alignment.center,
                    children: [
                      Icon(Icons.checklist_rounded, color: p.tx),
                      if (todos > 0)
                        Positioned(
                          top: 4,
                          left: XwSize.touch - 10,
                          child: Text(
                            todos > 99 ? '99+' : '$todos',
                            textScaler: TextScaler.noScaling,
                            style: xwText(XwText.cap, color: p.tx2, weight: FontWeight.w700, height: 1.2),
                          ),
                        ),
                    ],
                  ),
                ),
              ),
            ),
          ),
        Tooltip(
          message: tr('m.features.thread.thread_screen.19'),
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

  Widget _feedPane(ThreadController model, AppCard? card) => LayoutBuilder(
    builder: (context, box) => Column(
      children: [
        if (card != null)
          ConstrainedBox(
            constraints: BoxConstraints(maxHeight: (MediaQuery.sizeOf(context).height * .58).clamp(0.0, box.maxHeight)),
            child: ThreadDock(
              key: ValueKey(card.id),
              model: model,
              card: card,
              onEdit: () => _toChat(() => model.setEditing(true)),
              onAsk: () => _toChat(() => model.refer(true)),
            ),
          ),
        Expanded(
          child: ThreadFlow(
            model: model,
            pane: ThreadPane.feed,
            expanded: _expanded,
            focusId: _focusCard,
            onToggle: (id) => setState(() {
              if (!_expanded.remove(id)) _expanded.add(id);
            }),
          ),
        ),
      ],
    ),
  );

  Widget _chatPane(ThreadController model, AppCard? card) {
    final p = context.xw;
    final aboutCard = card != null && model.referenced;
    return Column(
      children: [
        Expanded(
          child: ThreadFlow(model: model, pane: ThreadPane.chat),
        ),
        if (aboutCard)
          Row(
            children: [
              Expanded(
                child: Text(
                  model.editing
                      ? (card.canReviseDraft
                            ? tr('m.features.thread.thread_screen.20', {'v': card.isReviewIntent ? tr('m.features.thread.thread_screen.38') : tr('m.common.reply'), 'v2': card.destination ?? card.shortTitle})
                            : tr('m.features.thread.thread_screen.21', {'shortTitle': card.shortTitle}))
                      : tr('m.features.thread.thread_screen.22', {'shortTitle': card.shortTitle}),
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: xwText(XwText.cap, color: p.tx2),
                ),
              ),
              IconButton(
                tooltip: model.editing ? tr('m.features.thread.thread_screen.23') : tr('m.features.thread.thread_screen.24'),
                onPressed: model.locked ? null : () => model.refer(false),
                icon: const Icon(Icons.close),
              ),
            ],
          ),
        DecoratedBox(
          decoration: ShapeDecoration(
            shape: StadiumBorder(side: model.editing ? BorderSide(color: p.tx2) : BorderSide.none),
          ),
          position: DecorationPosition.foreground,
          child: XwComposer(
            chat: !model.editing,
            hint: !model.online
                ? tr('m.features.thread.thread_screen.25')
                : model.editing
                ? (card?.canReviseDraft == true ? tr('m.features.thread.thread_screen.26') : tr('m.features.thread.thread_screen.27'))
                : aboutCard
                ? tr('m.features.thread.thread_screen.28')
                : tr('m.features.thread.thread_screen.29', {'v': ref.watch(assistantNameProvider)}),
            focusNode: _focus,
            enabled: !model.locked,
            leading: model.editing || !model.attachments.supported
                ? null
                : AttachmentAddButton(attachments: model.attachments, enabled: !model.locked && model.online),
            top: model.editing || model.attachments.isEmpty ? null : DraftAttachmentStrip(attachments: model.attachments),
            allowEmpty: !model.editing && model.attachments.ready,
            sendBlocked: !model.editing && !model.canSubmitAttachments,
            onSubmit: (text) async {
              final revising = model.editing && aboutCard;
              await model.submit(text);
              if (revising && mounted) setState(() => _pane = ThreadPane.feed);
            },
          ),
        ),
        const SizedBox(height: 8),
      ],
    );
  }

  Widget _tabBar(ThreadController model) {
    final p = context.xw;
    final waiting = model.waiting;
    final reply = _latestReply(model);
    final unread = _pane != ThreadPane.chat && reply != null && reply != _seenReply;
    Widget tab(ThreadPane pane, IconData icon, String label, Widget? badge, {bool lit = false}) {
      final on = _pane == pane;
      final color = on || lit ? p.tx : p.tx3;
      return Expanded(
        child: Padding(
          padding: const EdgeInsets.symmetric(horizontal: XwSpace.gutter),
          child: Semantics(
            button: true,
            selected: on,
            child: Material(
              color: on ? p.tabOn : Colors.transparent,
              shape: const StadiumBorder(),
              clipBehavior: Clip.antiAlias,
              child: InkWell(
                onTap: () => _openPane(model, pane),
                child: SizedBox(
                  height: XwSize.touch + 8,
                  child: Column(
                    mainAxisAlignment: MainAxisAlignment.center,
                    children: [
                      Row(
                        mainAxisSize: MainAxisSize.min,
                        children: [
                          Icon(icon, color: color),
                          ?badge,
                        ],
                      ),
                      Text(
                        label,
                        style: xwText(XwText.cap, color: color, weight: on || lit ? FontWeight.w700 : FontWeight.w400),
                      ),
                    ],
                  ),
                ),
              ),
            ),
          ),
        ),
      );
    }

    return DecoratedBox(
      decoration: BoxDecoration(
        color: p.bg,
        border: Border(top: BorderSide(color: p.s2)),
      ),
      child: SafeArea(
        top: false,
        minimum: const EdgeInsets.only(top: 6, left: 12, right: 12),
        child: Row(
          children: [
            tab(
              ThreadPane.feed,
              Icons.view_agenda_outlined,
              tr('m.features.thread.thread_screen.30'),
              waiting == 0
                  ? null
                  : Padding(
                      padding: const EdgeInsets.only(left: 4),
                      child: Text(
                        '$waiting',
                        style: xwText(XwText.cap, color: p.wait, weight: FontWeight.w700),
                      ),
                    ),
            ),
            tab(
              ThreadPane.chat,
              Icons.chat_bubble_outline_rounded,
              tr('m.features.thread.thread_screen.31'),
              unread
                  ? Padding(
                      padding: const EdgeInsets.only(left: 4, bottom: 12),
                      child: Semantics(label: tr('m.features.thread.thread_screen.32', {'v': ref.watch(assistantNameProvider)}), child: const XwOrb(size: 8)),
                    )
                  : null,
              lit: unread,
            ),
          ],
        ),
      ),
    );
  }

  void _maybeShowErrorToast(ThreadController model, AppCard? card) {
    String? message;
    final noticeError = model.generalError ?? model.dismissalError;
    if (noticeError != null && model.errorSeq != _shownErrorSeq) {
      _shownErrorSeq = model.errorSeq;
      message = noticeError;
      model.clearNoticeErrors();
    } else if (card == null && model.feed.error != null) {
      if (!identical(_shownFeedError, model.feed.error)) {
        _shownFeedError = model.feed.error;
        message = userFacingError(model.feed.error!);
      }
    } else if (model.feed.error == null) {
      _shownFeedError = null;
    }
    if (message == null) return;
    final text = message;
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (!mounted) return;
      final p = context.xw;
      ScaffoldMessenger.of(context)
        ..hideCurrentSnackBar()
        ..showSnackBar(
          SnackBar(
            backgroundColor: p.s2,
            behavior: SnackBarBehavior.floating,
            duration: const Duration(seconds: 4),
            shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(XwRadius.inner)),
            content: Row(
              children: [
                Icon(Icons.error_outline_rounded, size: 18, color: p.bad),
                const SizedBox(width: 8),
                Expanded(
                  child: Text(
                    text,
                    maxLines: 2,
                    overflow: TextOverflow.ellipsis,
                    style: xwText(XwText.sub, color: p.tx),
                  ),
                ),
              ],
            ),
          ),
        );
    });
  }

  /// 停在动态时玄武回了话：底栏上方弹一条，点一下进对话。
  void _maybeShowReplyToast(ThreadController model, String? reply) {
    if (_pane == ThreadPane.chat || reply == null || _seenReply == null) return;
    if (reply == _seenReply || reply == _toastedReply) return;
    _toastedReply = reply;
    final message = model.feed.items.whereType<MessageItem>().where((m) => m.id == reply).lastOrNull;
    final preview = message?.text.trim().split('\n').first ?? '';
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (!mounted || _pane == ThreadPane.chat) return;
      final p = context.xw;
      final messenger = ScaffoldMessenger.of(context);
      messenger
        ..hideCurrentSnackBar()
        ..showSnackBar(
          SnackBar(
            key: const ValueKey('reply-toast'),
            backgroundColor: p.s2,
            behavior: SnackBarBehavior.floating,
            duration: const Duration(seconds: 5),
            shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(XwRadius.inner)),
            padding: EdgeInsets.zero,
            content: Semantics(
              button: true,
              liveRegion: true,
              child: InkWell(
                onTap: () {
                  messenger.hideCurrentSnackBar();
                  _openPane(model, ThreadPane.chat);
                },
                child: Padding(
                  padding: const EdgeInsets.symmetric(horizontal: XwSpace.gap, vertical: XwSpace.gap * 0.75),
                  child: Row(
                    children: [
                      const XwOrb(size: 8),
                      const SizedBox(width: 12),
                      Expanded(
                        child: Column(
                          crossAxisAlignment: CrossAxisAlignment.start,
                          mainAxisSize: MainAxisSize.min,
                          children: [
                            Text(
                              tr('m.features.thread.thread_screen.33', {'v': assistantNameOf(context)}),
                              style: xwText(XwText.sub, color: p.tx, weight: FontWeight.w700),
                            ),
                            if (preview.isNotEmpty)
                              Text(
                                preview,
                                maxLines: 1,
                                overflow: TextOverflow.ellipsis,
                                style: xwText(XwText.sub, color: p.tx2),
                              ),
                          ],
                        ),
                      ),
                      Text(
                        tr('m.features.thread.thread_screen.34'),
                        style: xwText(XwText.sub, color: p.tx, weight: FontWeight.w700),
                      ),
                    ],
                  ),
                ),
              ),
            ),
          ),
        );
    });
  }

  @override
  Widget build(BuildContext context) {
    final model = ref.watch(threadControllerProvider);
    return ListenableBuilder(
      listenable: model,
      builder: (context, _) {
        final p = context.xw;
        _focusNotification(model);
        final session = widget.openedSessionId;
        if (session != null) {
          for (final item in model.feed.items.whereType<CardItem>()) {
            if (item.card.isAgentSession && item.card.subject.id == session) {
              _expanded.add('group:${item.card.sessionProject ?? tr('m.common.no_project')}');
              break;
            }
          }
        }
        final card = model.current;
        final reply = _latestReply(model);
        // 首次加载完的回复算已看过；之后在动态时新来的回复才点亮对话角标。
        if ((_seenReply == null && !model.feed.loading) || _pane == ThreadPane.chat) _seenReply = reply ?? '';
        _maybeShowReplyToast(model, reply);
        _maybeShowErrorToast(model, card);
        return Scaffold(
          bottomNavigationBar: _tabBar(model),
          body: SafeArea(
            bottom: false,
            child: Padding(
              padding: const EdgeInsets.symmetric(horizontal: XwSpace.gutter),
              child: Column(
                children: [
                  _header(model),
                  Expanded(
                    child: IndexedStack(index: _pane.index, children: [_feedPane(model, card), _chatPane(model, card)]),
                  ),
                  if (model.undoCount > 0 && _pane == ThreadPane.feed)
                    XwCard(
                      padding: const EdgeInsets.symmetric(horizontal: XwSpace.gap),
                      child: Row(
                        children: [
                          Expanded(
                            child: Text(tr('m.features.thread.thread_screen.35', {'undoCount': model.undoCount}), style: xwText(XwText.sub, color: p.tx)),
                          ),
                          ThreadAction(tr('m.features.thread.thread_screen.36'), model.undoDismissals),
                        ],
                      ),
                    ),
                ],
              ),
            ),
          ),
        );
      },
    );
  }
}
