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
import '../../state/session_reply_state.dart';
import '../../data/hub_client.dart' show HubRequestFailed, userFacingError;
import '../voice/voice_composer.dart';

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
    ref.listen(agentSessionProvider(widget.sessionId), (_, next) {
      if (next.asData?.value case final session?) actions.reconcile(session);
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
                      label: Text('玄武', style: xwText(XwText.sub, color: p.tx)),
                    ),
                    Expanded(
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Text(
                            session?.agent ?? 'agent',
                            style: xwText(
                              XwText.body,
                              weight: FontWeight.w800,
                              color: p.tx,
                            ),
                          ),
                          Text(
                            session == null
                                ? '正在连接…'
                                : [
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
                      '● ${session.open ? '会话开着' : '会话已关'} · 最近 ${_time(session.lastActiveAt)}',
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
                                  if (session.agent == 'codex' &&
                                      !reply.desktopNoticeDismissed)
                                    Row(
                                      crossAxisAlignment:
                                          CrossAxisAlignment.start,
                                      children: [
                                        Expanded(
                                          child: Padding(
                                            padding: const EdgeInsets.symmetric(
                                              vertical: XwSpace.gap / 2,
                                            ),
                                            child: Text(
                                              '手机续聊后，桌面需重新打开此会话才能看到新内容。',
                                              style: xwText(
                                                XwText.cap,
                                                color: p.tx3,
                                              ),
                                            ),
                                          ),
                                        ),
                                        IconButton(
                                          tooltip: '不再提示',
                                          onPressed:
                                              actions.dismissDesktopNotice,
                                          icon: Icon(
                                            Icons.close_rounded,
                                            size: XwText.h,
                                            color: p.tx3,
                                          ),
                                        ),
                                      ],
                                    ),
                                  if (!canReply && !reply.submitting)
                                    Padding(
                                      padding: const EdgeInsets.only(
                                        bottom: XwSpace.gap / 2,
                                      ),
                                      child: Text(
                                        session.continuation?.reason ??
                                            (localPending
                                                ? '消息已送达，回复会自动更新'
                                                : '此 hub 尚不支持续聊，请先在电脑上升级'),
                                        style: xwText(XwText.cap, color: p.tx2),
                                      ),
                                    ),
                                  VoiceComposer(
                                    run: true,
                                    enabled: canReply,
                                    hint: '直接对 ${session.agent} 说',
                                    focusNode: _focus,
                                    textController: _text,
                                    onSubmit: (text) async {
                                      if (text.length > 4000) {
                                        ScaffoldMessenger.of(context)
                                            .showSnackBar(
                                              SnackBar(
                                                backgroundColor: p.s2,
                                                content: Text(
                                                  '这一条最多 4000 字，请分开发送',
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
                                          tooltip: _copied ? '已复制' : '复制继续命令',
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
    final server = {
      for (final message in session.messages ?? const <SessionMessage>[])
        message.clientMessageId: message,
    };
    final visible = session.turns
        .map((turn) => turn.messageId)
        .whereType<String>()
        .toSet();
    final local = state.messages
        .where(
          (message) => !visible.contains(
            (server[message.clientId] ?? message.receipt)?.messageId,
          ),
        )
        .toList();
    final receipts = {
      for (final message in session.messages ?? const <SessionMessage>[])
        message.messageId: message,
    };
    final count = session.turns.length + local.length;
    return ListView.builder(
      reverse: true,
      padding: const EdgeInsets.all(XwSpace.gutter),
      itemCount: count == 0 ? 1 : count,
      itemBuilder: (context, index) {
        if (count == 0) {
          return Text(
            '还没有内容',
            textAlign: TextAlign.center,
            style: xwText(XwText.sub, color: context.xw.tx3),
          );
        }
        if (index < local.length) {
          final message = local[local.length - 1 - index];
          final receipt = server[message.clientId] ?? message.receipt;
          return Padding(
            key: ValueKey('local-${message.clientId}'),
            padding: const EdgeInsets.only(bottom: XwSpace.gap),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                Align(
                  alignment: Alignment.centerRight,
                  child: XwCard(
                    child: XwMarkdown(
                      data: message.text,
                      fontSize: XwText.body,
                    ),
                  ),
                ),
                const SizedBox(height: XwSpace.gap / 2),
                _MessageStatus(
                  status: receipt?.status ?? message.status,
                  reason: receipt?.reason ?? message.reason,
                  onRetry:
                      message.error != null &&
                          receipt == null &&
                          !state.submitting
                      ? () async {
                          try {
                            await ref
                                .read(
                                  sessionReplyProvider(widget.sessionId)
                                      .notifier,
                                )
                                .send(message.text, retryId: message.clientId);
                          } catch (_) {}
                        }
                      : null,
                  onEdit: receipt?.status == 'failed'
                      ? () => ref
                            .read(
                              sessionReplyProvider(widget.sessionId).notifier,
                            )
                            .draft(message.text)
                      : null,
                ),
              ],
            ),
          );
        }
        final turn =
            session.turns[session.turns.length - 1 - (index - local.length)];
        final receipt = receipts[turn.messageId];
        return Padding(
          key: ValueKey('session-turn-${turn.seq}'),
          padding: const EdgeInsets.only(bottom: XwSpace.gap),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              _Turn(turn: turn),
              if (receipt != null) ...[
                const SizedBox(height: XwSpace.gap / 2),
                _MessageStatus(
                  status: receipt.status,
                  reason: receipt.reason,
                  onEdit: receipt.status == 'failed' && turn.user != null
                      ? () => ref
                            .read(
                              sessionReplyProvider(widget.sessionId).notifier,
                            )
                            .draft(turn.user!)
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
      ? '这段会话已经不在了（超过 7 天会自动清理）'
      : userFacingError(error);
}

class _MessageStatus extends StatelessWidget {
  const _MessageStatus({
    required this.status,
    this.reason,
    this.onRetry,
    this.onEdit,
  });
  final String status;
  final String? reason;
  final VoidCallback? onRetry, onEdit;
  @override
  Widget build(BuildContext context) {
    final p = context.xw;
    final tone = switch (status) {
      'failed' => CardTone.problem,
      'completed' => CardTone.done,
      'waiting_approval' => CardTone.wait,
      _ => CardTone.run,
    };
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Wrap(
          crossAxisAlignment: WrapCrossAlignment.center,
          spacing: XwSpace.gap,
          children: [
            XwStatusPill(
              tone: tone,
              label: sessionMessageLabel(status, reason),
              showDot: false,
            ),
            if (onRetry != null)
              XwLink(run: true, label: '重试发送', onTap: onRetry!),
            if (onEdit != null)
              XwLink(run: true, label: '重新编辑', onTap: onEdit!),
          ],
        ),
        if (reason?.isNotEmpty == true)
          Padding(
            padding: const EdgeInsets.only(top: XwSpace.gap / 2),
            child: Text(
              reason!,
              style: xwText(
                XwText.cap,
                color: status == 'failed' ? p.bad : p.tx3,
              ),
            ),
          ),
      ],
    );
  }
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
