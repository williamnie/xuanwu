import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../contract/app_contract.dart';
import '../../data/hub_client.dart';
import '../../data/s6_subject_repository.dart';
import '../../data/thread_demo_repository.dart';
import '../../design/theme.dart';
import '../../design/tokens.g.dart';
import '../../design/widgets.dart';
import '../../l10n/l10n.dart';
import '../../state/assistant_name.dart';
import '../../state/feed_state.dart';
import '../../state/issue_state.dart';
import '../../state/matter_state.dart';
import '../../state/s6_subject_state.dart';
import '../../state/share_inbox.dart';
import '../../state/thread_state.dart';
import '../../state/voice_state.dart';
import 'attachment_views.dart';
import 'matter_drawer_sheet.dart';
import 'thread_controls.dart';
import 'owner_todo_sheet.dart';
import 'countdown_strip.dart';
import 'mention_menu.dart';
import 'thread_flow.dart';
import 'voice_hold_button.dart';

/// v0.4.0 0-Tab 单信息流首页：
/// 顶部（玄武状态 + 待定胶囊/清单图标 + 右上角设置）+ 中间唯一单信息流 + 底部极简输入框（支持按住说话）。
class ThreadScreen extends ConsumerStatefulWidget {
  const ThreadScreen({
    super.key,
    this.initialCardId,
    this.focusRequest,
    this.openedSessionId,
    this.openChat = false,
    this.reviseOnFocus = false,
  });

  final String? initialCardId;
  final int? focusRequest;
  final String? openedSessionId;
  final bool openChat;
  final bool reviseOnFocus;

  @override
  ConsumerState<ThreadScreen> createState() => _ThreadScreenState();
}

class _ThreadScreenState extends ConsumerState<ThreadScreen> {
  final _focus = FocusNode();
  final _composerText = TextEditingController();
  final _expanded = <String>{};
  String? _focusCard, _openedCard, _lastSpokenReplyId;
  int _shownErrorSeq = 0;
  Object? _shownFeedError;
  String? _shownVoiceError;
  bool _awaitingAutoSpeak = false;
  bool _shareBannerVisible = false;
  bool _voiceMode = false;
  int _scrollToBottomSeq = 0;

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
    _composerText.dispose();
    super.dispose();
  }

  void _consumeShare(ThreadController model, IncomingShare share) {
    if (share.text.isNotEmpty) {
      final existing = _composerText.text.trim();
      _composerText.text = existing.isEmpty ? share.text : '$existing\n${share.text}';
      _composerText.selection = TextSelection.collapsed(offset: _composerText.text.length);
    }
    if (share.files.isNotEmpty && model.attachments.supported) {
      model.attachments.add(share.files);
    }
    setState(() {
      _scrollToBottomSeq++;
      _shareBannerVisible = true;
      _voiceMode = false;
    });
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (!mounted) return;
      _focus.requestFocus();
    });
  }

  Future<void> _correctFactNotice(FactNoticeEntry entry) async {
    if (entry.proposalId.isEmpty) return;
    final note = await threadTextInput(
      context,
      tr('m.v04.fact_notice.correct_title'),
      '',
      maxLength: 300,
      singleLine: true,
    );
    if (note == null || !mounted) return;
    try {
      await ref.read(matterListControllerProvider.notifier).correctFactNotice(
            entry.matterId,
            entry.proposalId,
            note: note,
          );
      if (mounted) _showSnack(tr('m.v04.fact_notice.correct_done'));
    } catch (e) {
      if (mounted) _showSnack(userFacingError(e), isError: true);
    }
  }

  void _focusComposer(VoidCallback prepare) {
    if (_voiceMode) setState(() => _voiceMode = false);
    prepare();
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (mounted) _focus.requestFocus();
    });
  }

  void _focusFlowCard(String id) {
    setState(() {
      _expanded.add(id);
      _focusCard = id;
    });
  }

  Future<void> _openMatterDrawer(ThreadController model, MatterDrawerTab tab) async {
    if (model.feed.status.subjectsVersion != null) ref.invalidate(issueListProvider);
    final selectedId = await showMatterDrawerSheet(
      context,
      ref,
      model: model,
      initialTab: tab,
      onEditCard: (card) => _focusComposer(() {
        model.select(card.id);
        model.setEditing(true);
      }),
      onAskCard: (card) => _focusComposer(() {
        model.select(card.id);
        model.refer(true);
      }),
    );
    if (!mounted || selectedId == null) return;
    final exists = model.cards.any((c) => c.id == selectedId) ||
        model.feed.items.whereType<CardItem>().any((i) => i.card.id == selectedId);
    if (exists) {
      model.select(selectedId);
      _focusFlowCard(selectedId);
    } else {
      _showSnack(tr('m.features.thread.thread_screen.5'));
    }
  }

  void _openWaiting(ThreadController model) {
    if (model.decisions.isEmpty) {
      final questions = model.questions.length;
      if (questions == 0 && model.feed.status.subjectsVersion != null &&
          ref.read(issueListProvider).value?.issues.any((one) => one.status == IssueStatus.needsUser) == true) {
        // 看板问题也计入等你；快照尚未认出来源时，打开清单重新读取。
        ref.invalidate(issueListProvider);
        context.push('/issues');
        return;
      }
      if (questions >= model.waiting) {
        context.push('/sessions');
        return;
      }
    }
    _openMatterDrawer(model, MatterDrawerTab.waiting);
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
          ThreadRow(
            demo.online.value ? tr('m.features.thread.thread_screen.11') : tr('m.features.thread.thread_screen.12'),
            () => Navigator.pop(sheet, 'connection'),
          ),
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
      final hasCard = model.feed.items.whereType<CardItem>().any((i) => i.card.id == id);
      final hasBrief = model.feed.items.whereType<BriefItem>().any((b) => b.id == id);
      if (hasCard || hasBrief) {
        model.select(id);
        _focusFlowCard(id);
        if (widget.reviseOnFocus && hasCard) {
          _focusComposer(() => model.setEditing(true));
        }
      } else {
        _showSnack(tr('m.features.thread.thread_screen.13'));
      }
    });
  }

  void _showSnack(String text, {bool isError = false}) {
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
              if (isError) ...[
                Icon(Icons.error_outline_rounded, size: 18, color: p.bad),
                const SizedBox(width: 8),
              ],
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
  }

  void _maybeShowErrorToast(ThreadController model, AppCard? card, VoiceState voice) {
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

    if (message == null && voice.error != null && voice.error != _shownVoiceError) {
      _shownVoiceError = voice.error;
      message = voice.error;
      WidgetsBinding.instance.addPostFrameCallback((_) {
        if (mounted) ref.read(voiceControllerProvider.notifier).clearError();
      });
    } else if (voice.error == null) {
      _shownVoiceError = null;
    }

    if (message == null) return;
    final text = message;
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (mounted) _showSnack(text, isError: true);
    });
  }

  void _maybeAutoSpeakReply(ThreadController model, VoiceState voice) {
    final latest = model.feed.items
        .whereType<MessageItem>()
        .where((m) => m.speaker == Speaker.xuanwu && m.text.isNotEmpty)
        .lastOrNull;
    if (latest == null) return;
    final stillStreaming = model.feed.liveReplies.contains(latest.id);
    if (_awaitingAutoSpeak && !stillStreaming && latest.id != _lastSpokenReplyId) {
      _awaitingAutoSpeak = false;
      _lastSpokenReplyId = latest.id;
      if (voice.supported && voice.status.ttsEnabled && voice.autoSpeakOnVoice) {
        WidgetsBinding.instance.addPostFrameCallback((_) {
          if (mounted) {
            ref.read(voiceControllerProvider.notifier).toggleSpeak(latest.id, latest.text);
          }
        });
      }
    }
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
    final waiting = model.waiting;
    final board = ref.watch(issueListProvider);
    final showBoard = board.value != null || board.hasError;
    final hasAskingSession = model.feed.items.any(
      (item) => item is CardItem && item.card.isAgentSession && item.card.kind == CardKind.decide && !model.locallyHidden(item),
    );
    final openUnknownCount = model.feed.status.subjectsVersion == null
        ? 0
        : (ref.watch(unknownActionsProvider).value ?? const <UnknownActionRow>[])
            .where((row) => row.disposition == UnknownActionDisposition.open)
            .length;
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
        // 英文待处理计数较宽，名字和状态沿用带看板入口时的双行排法。
        if (showBoard || (waiting > 0 && appLanguage.value == 'en-US'))
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(ref.watch(assistantNameProvider), maxLines: 1, overflow: TextOverflow.ellipsis,
                    style: xwText(XwText.h, color: p.tx, weight: FontWeight.w800)),
                Text(status, maxLines: 1, overflow: TextOverflow.ellipsis, style: xwText(XwText.cap, color: p.tx2)),
              ],
            ),
          )
        else ...[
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
        ],
        if (showBoard)
          IconButton(
            tooltip: tr('m.board.title'),
            icon: Icon(Icons.view_kanban_outlined, size: 20, color: p.tx2),
            onPressed: model.locked ? null : () {
              ref.invalidate(issueListProvider);
              context.push('/issues');
            },
          ),
        if (model.feed.status.today != null)
          IconButton(
            tooltip: tr('m.owner_todos.today_count', {'n': model.feed.status.today}),
            icon: Icon(Icons.checklist_rounded, size: 20, color: p.tx2),
            onPressed: model.locked ? null : () => showOwnerTodos(context),
          ),
        Tooltip(
          message: tr('m.v04.header.sessions'),
          child: Semantics(
            button: true,
            label: tr('m.v04.header.sessions'),
            child: InkWell(
              key: const ValueKey('header-sessions-btn'),
              onTap: model.locked ? null : () => context.push('/sessions'),
              borderRadius: BorderRadius.circular(XwRadius.pill),
              child: SizedBox.square(
                dimension: XwSize.touch,
                child: Stack(
                  alignment: Alignment.center,
                  children: [
                    Icon(Icons.terminal_rounded, size: 20, color: p.tx2),
                    if (hasAskingSession)
                      Positioned(
                        top: 10,
                        right: 10,
                        child: Container(
                          width: 6,
                          height: 6,
                          decoration: BoxDecoration(color: p.wait, shape: BoxShape.circle),
                        ),
                      ),
                  ],
                ),
              ),
            ),
          ),
        ),
        if (waiting > 0)
          Semantics(
            button: true,
            label: tr('m.v04.header.pending', {'n': waiting}),
            child: InkWell(
              key: const ValueKey('header-pending-pill'),
              borderRadius: BorderRadius.circular(XwRadius.pill),
              onTap: model.locked ? null : () => _openWaiting(model),
              child: Container(
                height: 34,
                padding: const EdgeInsets.symmetric(horizontal: 12),
                decoration: BoxDecoration(
                  color: p.accentSoft,
                  borderRadius: BorderRadius.circular(XwRadius.pill),
                ),
                child: Row(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    Container(
                      width: 6,
                      height: 6,
                      decoration: BoxDecoration(color: p.accentInk, shape: BoxShape.circle),
                    ),
                    const SizedBox(width: 6),
                    Text(
                      tr('m.v04.header.pending', {'n': waiting}),
                      style: xwText(XwText.cap, color: p.accentInk, weight: FontWeight.w700),
                    ),
                  ],
                ),
              ),
            ),
          )
        else
          Tooltip(
            message: openUnknownCount > 0 ? tr('m.s6.unknown_tab') : tr('m.v04.header.view_matters'),
            child: InkWell(
              key: const ValueKey('header-quiet-matters'),
              onTap: model.locked
                  ? null
                  : () => _openMatterDrawer(
                        model,
                        openUnknownCount > 0 ? MatterDrawerTab.checking : MatterDrawerTab.running,
                      ),
              borderRadius: BorderRadius.circular(XwRadius.pill),
              child: SizedBox.square(
                dimension: XwSize.touch,
                child: Stack(
                  alignment: Alignment.center,
                  children: [
                    Icon(Icons.format_list_bulleted_rounded, color: p.tx3),
                    if (openUnknownCount > 0)
                      Positioned(
                        top: 10,
                        right: 10,
                        child: Container(
                          width: 6,
                          height: 6,
                          decoration: BoxDecoration(color: p.wait, shape: BoxShape.circle),
                        ),
                      ),
                  ],
                ),
              ),
            ),
          ),
        Tooltip(
          message: tr('m.features.thread.thread_screen.19'),
          child: Semantics(
            button: true,
            child: InkWell(
              key: const ValueKey('header-settings-btn'),
              onTap: () => context.push('/me'),
              borderRadius: BorderRadius.circular(XwRadius.pill),
              child: SizedBox.square(
                dimension: XwSize.touch,
                child: Align(
                  alignment: Alignment.centerRight,
                  child: Icon(Icons.settings_outlined, color: p.tx),
                ),
              ),
            ),
          ),
        ),
      ],
    );
  }

  Widget _composer(ThreadController model, AppCard? card) {
    final canRecord = ref.watch(voiceControllerProvider.select((voice) => voice.supported && voice.status.asrEnabled));
    final p = context.xw;
    final aboutCard = card != null && model.referenced;
    return Column(
      mainAxisSize: MainAxisSize.min,
      children: [
        const VoiceStatusBanner(),
        if (_shareBannerVisible)
          Padding(
            padding: const EdgeInsets.only(bottom: 6),
            child: Row(
              key: const ValueKey('share-attached-banner'),
              children: [
                Icon(Icons.ios_share_rounded, size: 15, color: p.accentInk),
                const SizedBox(width: 6),
                Expanded(
                  child: Text(
                    tr('m.v04.share.attached'),
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: xwText(XwText.cap, color: p.tx2),
                  ),
                ),
                IconButton(
                  tooltip: tr('m.v04.drawer.close'),
                  visualDensity: VisualDensity.compact,
                  onPressed: () => setState(() => _shareBannerVisible = false),
                  icon: Icon(Icons.close_rounded, size: 16, color: p.tx3),
                ),
              ],
            ),
          ),
        if (aboutCard)
          Row(
            children: [
              Expanded(
                child: Text(
                  model.editing
                      ? (card.canReviseDraft
                            ? tr('m.features.thread.thread_screen.20', {
                                'v': card.isReviewIntent ? tr('m.features.thread.thread_screen.38') : tr('m.common.reply'),
                                'v2': card.destination ?? card.shortTitle,
                              })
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
            textController: _composerText,
            hint: !model.online
                ? tr('m.features.thread.thread_screen.25')
                : model.editing
                ? (card?.canReviseDraft == true ? tr('m.features.thread.thread_screen.26') : tr('m.features.thread.thread_screen.27'))
                : aboutCard
                ? tr('m.features.thread.thread_screen.28')
                : tr('m.features.thread.thread_screen.29', {'v': ref.watch(assistantNameProvider)}),
            focusNode: _focus,
            enabled: !model.locked,
            leading: model.editing || !canRecord
                ? null
                : VoiceModeToggleButton(
                    voiceMode: _voiceMode && model.attachments.isEmpty,
                    enabled: !model.locked,
                    onPressed: () {
                      final nextVoice = !(_voiceMode && model.attachments.isEmpty);
                      setState(() => _voiceMode = nextVoice);
                      if (nextVoice) {
                        _focus.unfocus();
                      } else {
                        WidgetsBinding.instance.addPostFrameCallback((_) {
                          if (mounted) _focus.requestFocus();
                        });
                      }
                    },
                  ),
            top: model.editing || model.attachments.isEmpty ? null : DraftAttachmentStrip(attachments: model.attachments),
            centerOverride: !model.editing && canRecord && _voiceMode && model.attachments.isEmpty
                ? VoiceHoldBar(
                    enabled: !model.locked && model.online,
                    onTranscribed: (text) async {
                      _awaitingAutoSpeak = true;
                      final latest = model.feed.items
                          .whereType<MessageItem>()
                          .where((m) => m.speaker == Speaker.xuanwu)
                          .lastOrNull;
                      _lastSpokenReplyId = latest?.id;
                      setState(() => _scrollToBottomSeq++);
                      await model.submit(text);
                    },
                  )
                : null,
            trailing: model.editing || !model.attachments.supported
                ? null
                : AttachmentAddButton(attachments: model.attachments, enabled: !model.locked && model.online),
            allowEmpty: !model.editing && model.attachments.ready,
            sendBlocked: !model.editing && !model.canSubmitAttachments,
            onSubmit: (text) async {
              _awaitingAutoSpeak = false;
              setState(() {
                _scrollToBottomSeq++;
                _shareBannerVisible = false;
              });
              await model.submit(text);
            },
          ),
        ),
      ],
    );
  }

  @override
  Widget build(BuildContext context) {
    final model = ref.watch(threadControllerProvider);
    final voice = ref.watch(voiceControllerProvider);
    final pendingShare = ref.watch(shareInboxProvider);
    if (pendingShare != null) {
      WidgetsBinding.instance.addPostFrameCallback((_) {
        if (!mounted) return;
        final share = ref.read(shareInboxProvider.notifier).take();
        if (share != null) _consumeShare(model, share);
      });
    }
    ref.listen(feedControllerProvider, (prev, next) {
      if (prev != null && !identical(prev.items, next.items)) {
        ref.read(matterListControllerProvider.notifier).refresh();
      }
    });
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
        _maybeAutoSpeakReply(model, voice);
        _maybeShowErrorToast(model, card, voice);
        return Scaffold(
          body: SafeArea(
            child: Padding(
              padding: const EdgeInsets.symmetric(horizontal: XwSpace.gutter),
              child: Column(
                children: [
                  _header(model),
                  Expanded(
                    child: Stack(
                      children: [
                        Positioned.fill(child: ThreadFlow(
                          model: model,
                          pane: ThreadPane.stream,
                          expanded: _expanded,
                          focusId: _focusCard,
                          onToggle: (id) => setState(() {
                            if (!_expanded.remove(id)) _expanded.add(id);
                          }),
                          onEditCard: (c) => _focusComposer(() {
                            model.select(c.id);
                            model.setEditing(true);
                          }),
                          onAskCard: (c) => _focusComposer(() {
                            model.select(c.id);
                            model.refer(true);
                          }),
                          onSpeak: voice.supported && voice.status.ttsEnabled
                              ? (msgId, text) => ref.read(voiceControllerProvider.notifier).toggleSpeak(msgId, text)
                              : null,
                          speakingMessageId: voice.playingMessageId,
                          onJumpToCard: (id) => _focusFlowCard(id),
                          onCorrectFactNotice: _correctFactNotice,
                          scrollToBottomSeq: _scrollToBottomSeq,
                        )),
                        Positioned.fill(child: MentionMenu(input: _composerText, focus: _focus, enabled: !model.locked && !model.editing)),
                      ],
                    ),
                  ),
                  if (hasHeldOversizeMessage(model.feed.items))
                    Padding(
                      padding: const EdgeInsets.only(bottom: 8),
                      child: XwCard(
                        key: const ValueKey('held-oversize-retry-bar'),
                        padding: const EdgeInsets.symmetric(horizontal: XwSpace.gap, vertical: 8),
                        child: Column(
                          crossAxisAlignment: CrossAxisAlignment.start,
                          mainAxisSize: MainAxisSize.min,
                          children: [
                            Text(
                              tr('m.s6.held_oversize_hint'),
                              style: xwText(XwText.sub, color: p.tx),
                            ),
                            const SizedBox(height: 4),
                            Wrap(
                              spacing: 8,
                              runSpacing: 4,
                              children: [
                                ThreadAction(
                                  tr('m.s6.retry_held_btn'),
                                  model.online && !model.locked
                                      ? () {
                                          setState(() => _scrollToBottomSeq++);
                                          model.submit(tr('m.s6.retry_held_command'));
                                        }
                                      : null,
                                  pill: true,
                                ),
                                ThreadAction(
                                  tr('m.s6.discard_held_btn'),
                                  model.online && !model.locked
                                      ? () {
                                          setState(() => _scrollToBottomSeq++);
                                          model.submit(tr('m.s6.discard_held_command'));
                                        }
                                      : null,
                                  pill: true,
                                ),
                              ],
                            ),
                          ],
                        ),
                      ),
                    ),
                  if (model.undoCount > 0)
                    Padding(
                      padding: const EdgeInsets.only(bottom: 8),
                      child: XwCard(
                        padding: const EdgeInsets.symmetric(horizontal: XwSpace.gap),
                        child: Row(
                          children: [
                            Expanded(
                              child: Text(
                                tr('m.features.thread.thread_screen.35', {'undoCount': model.undoCount}),
                                style: xwText(XwText.sub, color: p.tx),
                              ),
                            ),
                            ThreadAction(tr('m.features.thread.thread_screen.36'), model.undoDismissals),
                          ],
                        ),
                      ),
                    ),
                  const CountdownStrip(),
                  _composer(model, card),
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
