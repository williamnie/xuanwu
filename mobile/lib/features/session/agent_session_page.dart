import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../contract/agent_session_contract.dart';
import '../../contract/app_contract.dart';
import '../../design/theme.dart';
import '../../design/tokens.g.dart';
import '../../design/widgets.dart';
import '../../design/markdown.dart';
import '../../state/agent_session_state.dart';
import '../../state/foreground_notice.dart';
import '../../state/session_reply_state.dart';
import '../../data/hub_client.dart' show HubRequestFailed, userFacingError;
import '../../state/assistant_name.dart';
import '../../l10n/l10n.dart';
import '../../state/subject_review_state.dart';
import 'subject_review_sheet.dart';

class AgentSessionPage extends ConsumerStatefulWidget {
  const AgentSessionPage({
    super.key,
    required this.sessionId,
    this.focusReply = false,
  });
  final String sessionId;
  final bool focusReply;
  @override
  ConsumerState<AgentSessionPage> createState() => _AgentSessionPageState();
}

class _AgentSessionPageState extends ConsumerState<AgentSessionPage> {
  bool _copied = false, _focused = false;
  late final _text = TextEditingController(
    text: ref.read(sessionReplyProvider(widget.sessionId)).draft,
  );
  final _focus = FocusNode();
  @override
  void initState() {
    super.initState();
    _text.addListener(_draftChanged);
  }

  void _draftChanged() => ref
      .read(sessionReplyProvider(widget.sessionId).notifier)
      .draft(_text.text);
  @override
  void didUpdateWidget(AgentSessionPage oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.sessionId != widget.sessionId) {
      _text.text = ref.read(sessionReplyProvider(widget.sessionId)).draft;
      _copied = false;
      _focused = false;
    }
    if (widget.focusReply && !oldWidget.focusReply) _focused = false;
  }

  @override
  void dispose() {
    _text.removeListener(_draftChanged);
    _text.dispose();
    _focus.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final p = context.xw;
    final provider = sessionReplyProvider(widget.sessionId);
    final value = ref.watch(agentSessionProvider(widget.sessionId));
    final session = value.asData?.value;
    final reply = ref.watch(provider);
    final actions = ref.read(provider.notifier);
    ref.listen(agentSessionProvider(widget.sessionId), (previous, next) {
      if (next.asData?.value case final session?) {
        actions.reconcile(session);
        ref
            .read(foregroundNoticesProvider.notifier)
            .sessionUpdated(previous?.asData?.value, session);
      }
    });
    ref.listen(provider, (_, next) {
      if (_text.text != next.draft) {
        _text.value = TextEditingValue(
          text: next.draft,
          selection: TextSelection.collapsed(offset: next.draft.length),
        );
      }
    });
    final localPending = reply.messages.any(
      (message) => !['completed', 'failed'].contains(message.status),
    );
    final waiting =
        localPending || _isBusyReason(session?.continuation?.reason);
    final canReply =
        session?.continuation?.canReply == true &&
        !reply.submitting &&
        !localPending;
    if (widget.focusReply && canReply && !_focused) {
      _focused = true;
      WidgetsBinding.instance.addPostFrameCallback((_) {
        if (mounted) _focus.requestFocus();
      });
    }
    return Scaffold(
      body: SafeArea(
        child: LayoutBuilder(
          builder: (context, _) => Column(
            children: [
              Padding(
                padding: const EdgeInsets.all(XwSpace.gap),
                child: Row(
                  children: [
                    TextButton.icon(
                      onPressed: () =>
                          context.canPop() ? context.pop() : context.go('/'),
                      icon: Icon(Icons.chevron_left, color: p.tx),
                      label: Text(
                        ref.watch(assistantNameProvider),
                        style: xwText(XwText.sub, color: p.tx),
                      ),
                    ),
                    Expanded(
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Text(
                            session?.title ?? tr('m.features.session.agent_session_page.1'),
                            maxLines: 2,
                            overflow: TextOverflow.ellipsis,
                            style: xwText(
                              XwText.body,
                              weight: FontWeight.w800,
                              color: p.tx,
                            ),
                          ),
                          Text(
                            session == null
                                ? tr('m.features.session.agent_session_page.2')
                                : [
                                    session.agent,
                                    session.project,
                                    session.branch,
                                    session.machine,
                                  ].where((s) => s.isNotEmpty).join(' · '),
                            maxLines: 1,
                            overflow: TextOverflow.ellipsis,
                            style: xwText(XwText.cap, color: p.tx3),
                          ),
                        ],
                      ),
                    ),
                    if (session?.subjectKey case final key?)
                      if (ref.watch(subjectRepositoryProvider) != null)
                        IconButton(
                          tooltip: tr('m.subject_review.title'),
                          icon: Icon(Icons.fact_check_outlined, color: p.run),
                          onPressed: () => showSubjectReview(context, key),
                        ),
                  ],
                ),
              ),
              if (session != null)
                Padding(
                  padding: const EdgeInsets.symmetric(
                    horizontal: XwSpace.gutter,
                  ),
                  child: Align(
                    alignment: Alignment.centerLeft,
                    child: Text(
                      tr('m.features.session.agent_session_page.3', {'v': session.open ? tr('m.features.session.agent_session_page.22') : tr('m.features.session.agent_session_page.23'), 'v2': _time(session.lastActiveAt)}),
                      style: xwText(XwText.cap, color: p.run),
                    ),
                  ),
                ),
              Expanded(
                child: LayoutBuilder(
                  builder: (context, available) => Column(
                    children: [
                      Expanded(
                        child: value.when(
                          loading: () => const Center(child: XwOrb()),
                          error: (error, _) => Center(
                            child: Padding(
                              padding: const EdgeInsets.all(XwSpace.gutter),
                              child: Text(
                                _errorText(error),
                                textAlign: TextAlign.center,
                                style: xwText(XwText.sub, color: p.bad),
                              ),
                            ),
                          ),
                          data: (session) => _timeline(session, reply),
                        ),
                      ),
                      if (session != null)
                        ConstrainedBox(
                          constraints: BoxConstraints(
                            maxHeight: available.maxHeight * 0.6,
                          ),
                          child: SingleChildScrollView(
                            child: Padding(
                              padding: const EdgeInsets.fromLTRB(
                                XwSpace.gutter,
                                XwSpace.gap,
                                XwSpace.gutter,
                                XwSpace.cardPad,
                              ),
                              child: Column(
                                mainAxisSize: MainAxisSize.min,
                                crossAxisAlignment: CrossAxisAlignment.stretch,
                                children: [
                                  if ((!canReply ||
                                          (session.continuation?.reason ?? '')
                                              .isNotEmpty) &&
                                      !reply.submitting)
                                    Padding(
                                      padding: const EdgeInsets.only(
                                        bottom: XwSpace.gap / 2,
                                      ),
                                      child: Text(
                                        waiting
                                            ? tr('m.features.session.agent_session_page.4')
                                            : _failureDescription(
                                                session.continuation?.reason ?? tr('m.features.session.agent_session_page.5'),
                                              ),
                                        style: xwText(
                                          waiting ? XwText.cap : XwText.sub,
                                          color: waiting ? p.tx2 : p.bad,
                                        ),
                                      ),
                                    ),
                                  XwComposer(
                                    run: true,
                                    enabled: canReply,
                                    hint: tr('m.features.session.agent_session_page.6', {'agent': session.agent}),
                                    focusNode: _focus,
                                    textController: _text,
                                    onSubmit: (text) async {
                                      if (text.length > 4000) {
                                        ScaffoldMessenger.of(context)
                                            .showSnackBar(
                                              SnackBar(
                                                backgroundColor: p.s2,
                                                content: Text(
                                                  tr('m.features.session.agent_session_page.7'),
                                                  style: xwText(
                                                    XwText.sub,
                                                    color: p.tx,
                                                  ),
                                                ),
                                              ),
                                            );
                                        throw const FormatException(
                                          'message too long',
                                        );
                                      }
                                      await actions.send(text);
                                    },
                                  ),
                                  const SizedBox(height: XwSpace.gap / 2),
                                  Container(
                                    padding: const EdgeInsets.only(
                                      left: XwSpace.gap,
                                    ),
                                    decoration: BoxDecoration(
                                      color: p.s2,
                                      borderRadius: BorderRadius.circular(
                                        XwRadius.tool,
                                      ),
                                    ),
                                    child: Row(
                                      children: [
                                        Expanded(
                                          child: Text(
                                            session.resumeCommand,
                                            maxLines: 1,
                                            overflow: TextOverflow.ellipsis,
                                            style: xwText(
                                              XwText.cap,
                                              mono: true,
                                              color: p.tx2,
                                            ),
                                          ),
                                        ),
                                        IconButton(
                                          tooltip: _copied ? tr('m.features.session.agent_session_page.8') : tr('m.features.session.agent_session_page.9'),
                                          onPressed: () async {
                                            try {
                                              await Clipboard.setData(
                                                ClipboardData(
                                                  text: session.resumeCommand,
                                                ),
                                              );
                                              if (mounted) {
                                                setState(() => _copied = true);
                                              }
                                            } on PlatformException {
                                              /* Keep the command visible for manual copying. */
                                            }
                                          },
                                          icon: Icon(
                                            _copied
                                                ? Icons.check
                                                : Icons.copy_rounded,
                                            color: _copied ? p.run : p.tx2,
                                            size: XwText.h,
                                          ),
                                        ),
                                      ],
                                    ),
                                  ),
                                ],
                              ),
                            ),
                          ),
                        ),
                    ],
                  ),
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }

  Widget _timeline(AgentSession session, SessionReplyState state) {
    final receipts = session.messages ?? const <SessionMessage>[];
    final byClient = {
      for (final receipt in receipts) receipt.clientMessageId: receipt,
    };
    final byMessage = {
      for (final receipt in receipts) receipt.messageId: receipt,
    };
    final bound = session.turns
        .map((turn) => turn.messageId)
        .whereType<String>()
        .toSet();
    final localIds = state.messages.map((message) => message.clientId).toSet();
    // 拒绝投递时不会产生原生轮次。冷启动后仍从服务端回执恢复错误与时间。
    final entries =
        <
          ({
            String at,
            AgentSessionTurn? turn,
            LocalSessionMessage? local,
            SessionMessage? receipt,
          })
        >[
          for (final turn in session.turns)
            (
              at: turn.at,
              turn: turn,
              local: null,
              receipt: byMessage[turn.messageId],
            ),
          for (final message in state.messages)
            if (!bound.contains(
              (byClient[message.clientId] ?? message.receipt)?.messageId,
            ))
              (
                at: byClient[message.clientId]?.createdAt ?? message.at,
                turn: null,
                local: message,
                receipt: byClient[message.clientId] ?? message.receipt,
              ),
          for (final receipt in receipts)
            if (!bound.contains(receipt.messageId) &&
                !localIds.contains(receipt.clientMessageId))
              (
                at: receipt.createdAt,
                turn: null,
                local: null,
                receipt: receipt,
              ),
        ];
    final ordered = entries.indexed.toList()
      ..sort((a, b) {
        final time = b.$2.at.compareTo(a.$2.at);
        return time == 0 ? b.$1.compareTo(a.$1) : time;
      });
    return ListView.builder(
      reverse: true,
      padding: const EdgeInsets.all(XwSpace.gutter),
      itemCount: ordered.isEmpty ? 1 : ordered.length,
      itemBuilder: (context, index) {
        if (ordered.isEmpty) {
          return Text(
            tr('m.features.session.agent_session_page.10'),
            textAlign: TextAlign.center,
            style: xwText(XwText.sub, color: context.xw.tx3),
          );
        }
        final entry = ordered[index].$2;
        final turn = entry.turn, local = entry.local, receipt = entry.receipt;
        final status = receipt?.status ?? local?.status;
        final text = turn?.user ?? local?.text ?? receipt?.text;
        final hasText = text != null && text.isNotEmpty;
        final canEdit = hasText && (state.draft.isEmpty || state.draft == text);
        return Padding(
          key: ValueKey(
            turn != null
                ? 'session-turn-${turn.seq}'
                : local != null
                ? 'local-${local.clientId}'
                : 'receipt-${receipt!.messageId}',
          ),
          padding: const EdgeInsets.only(bottom: XwSpace.gap),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              if (turn != null)
                _Turn(turn: turn)
              else if (hasText)
                Align(
                  alignment: Alignment.centerRight,
                  child: XwCard(
                    child: XwMarkdown(data: text, fontSize: XwText.body),
                  ),
                ),
              if (status != null) ...[
                if (turn != null || hasText)
                  const SizedBox(height: XwSpace.gap / 2),
                _MessageStatus(
                  at: receipt?.createdAt ?? entry.at,
                  status: status,
                  deliveryUnconfirmed:
                      receipt == null && local?.deliveryUnconfirmed == true,
                  reason: receipt?.reason ?? local?.reason,
                  onRetry:
                      local?.deliveryUnconfirmed == true &&
                          receipt == null &&
                          !state.submitting &&
                          session.continuation?.canReply == true
                      ? () async {
                          try {
                            await ref
                                .read(
                                  sessionReplyProvider(widget.sessionId)
                                      .notifier,
                                )
                                .send(local!.text, retryId: local.clientId);
                          } catch (_) {
                            /* 原消息保留失败原因及重试入口。 */
                          }
                        }
                      : null,
                  onCopy: hasText && status == 'failed'
                      ? () async {
                          await Clipboard.setData(ClipboardData(text: text));
                          if (context.mounted) {
                            ScaffoldMessenger.of(context).showSnackBar(
                              SnackBar(content: Text(tr('m.features.session.agent_session_page.11'))),
                            );
                          }
                        }
                      : null,
                  onEdit: canEdit && receipt?.status == 'failed'
                      ? () {
                          ref
                              .read(
                                sessionReplyProvider(widget.sessionId).notifier,
                              )
                              .draft(text);
                          _focus.requestFocus();
                        }
                      : null,
                ),
              ],
            ],
          ),
        );
      },
    );
  }

  String _errorText(Object error) =>
      error is HubRequestFailed && error.status == 404
      ? tr('m.features.session.agent_session_page.12')
      : userFacingError(error);
}

class _MessageStatus extends StatelessWidget {
  const _MessageStatus({
    required this.status,
    required this.at,
    this.reason,
    this.deliveryUnconfirmed = false,
    this.onRetry,
    this.onEdit,
    this.onCopy,
  });
  final String status, at;
  final bool deliveryUnconfirmed;
  final String? reason;
  final VoidCallback? onRetry, onEdit, onCopy;
  @override
  Widget build(BuildContext context) {
    final p = context.xw;
    if (status == 'failed') {
      final uncertain =
          deliveryUnconfirmed ||
          _isUnconfirmedReason(reason);
      return Semantics(
        liveRegion: true,
        child: DecoratedBox(
          decoration: BoxDecoration(
            color: p.badSoft,
            borderRadius: BorderRadius.circular(XwRadius.tool),
          ),
          child: Padding(
            padding: const EdgeInsets.all(XwSpace.cardPad),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Wrap(
                  spacing: XwSpace.gap,
                  crossAxisAlignment: WrapCrossAlignment.center,
                  children: [
                    Icon(
                      Icons.error_outline_rounded,
                      color: p.bad,
                      size: XwText.h,
                    ),
                    Text(
                      uncertain ? tr('m.features.session.agent_session_page.13') : tr('m.features.session.agent_session_page.14'),
                      style: xwText(
                        XwText.body,
                        weight: FontWeight.w700,
                        color: p.bad,
                      ),
                    ),
                    Text(_time(at), style: xwText(XwText.cap, color: p.tx2)),
                  ],
                ),
                const SizedBox(height: XwSpace.gap),
                Text(
                  _failureDescription(reason),
                  style: xwText(XwText.sub, color: p.tx),
                ),
                if (onRetry != null)
                  XwLink(run: true, label: tr('m.features.session.agent_session_page.15'), onTap: onRetry!),
                if (onCopy != null)
                  XwLink(run: true, label: tr('m.features.session.agent_session_page.16'), onTap: onCopy!),
                if (onEdit != null)
                  XwLink(run: true, label: tr('m.features.session.agent_session_page.17'), onTap: onEdit!),
              ],
            ),
          ),
        ),
      );
    }
    final tone = switch (status) {
      'completed' => CardTone.done,
      'waiting_approval' => CardTone.wait,
      _ => CardTone.run,
    };
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        XwStatusPill(
          tone: tone,
          label: sessionMessageLabel(status, reason),
          showDot: false,
        ),
        if (reason?.isNotEmpty == true)
          Padding(
            padding: const EdgeInsets.only(top: XwSpace.gap / 2),
            child: Text(reason!, style: xwText(XwText.cap, color: p.tx3)),
          ),
      ],
    );
  }
}

String _failureDescription(String? reason) {
  final detail = reason?.trim() ?? '';
  // hub 的原因文案随系统语言变：中英文都认。
  if (detail == '续聊未确认送达，请查看电脑会话；不会自动重发' || detail.startsWith('Delivery of the continued message isn')) {
    return tr('m.features.session.agent_session_page.18');
  }
  if ((detail.contains('已重启') && detail.contains('投递结果未知')) || (detail.contains('restarted') && detail.contains('delivery result is unknown'))) {
    return tr('m.features.session.agent_session_page.19');
  }
  if (detail.isEmpty || detail == '续聊失败，请在电脑上查看会话') {
    return tr('m.features.session.agent_session_page.20');
  }
  if (detail.contains('请') || detail.contains('后再') || detail.contains('可在') || appLanguage.value == 'en-US') {
    return detail;
  }
  return tr('m.features.session.agent_session_page.21', {'detail': detail});
}

String _time(String iso) {
  final at = DateTime.tryParse(iso)?.toLocal();
  if (at == null) return '';
  return '${at.month}/${at.day} ${at.hour.toString().padLeft(2, '0')}:${at.minute.toString().padLeft(2, '0')}';
}

class _Turn extends StatelessWidget {
  const _Turn({required this.turn});
  final AgentSessionTurn turn;
  @override
  Widget build(BuildContext context) => Column(
    crossAxisAlignment: CrossAxisAlignment.stretch,
    children: [
      if (turn.user != null)
        Align(
          alignment: Alignment.centerRight,
          child: XwCard(
            child: XwMarkdown(data: turn.user!, fontSize: XwText.body),
          ),
        ),
      if (turn.user != null && turn.assistant != null)
        const SizedBox(height: XwSpace.gap),
      if (turn.assistant != null) XwMarkdown(data: turn.assistant!),
    ],
  );
}

/// hub 的原因文案随系统语言变，中英文都认。
bool _isBusyReason(String? reason) =>
    reason == '上一条消息仍在处理' || reason == 'The previous message is still being processed';

bool _isUnconfirmedReason(String? reason) {
  final text = reason ?? '';
  return text.contains('未确认送达') || text.contains('投递结果未知') || text.contains('isn\'t confirmed') || text.contains('delivery result is unknown');
}
