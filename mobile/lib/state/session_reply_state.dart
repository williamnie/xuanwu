import 'dart:async';
import 'dart:math';

import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../app/providers.dart';
import '../contract/agent_session_contract.dart';
import '../data/hub_client.dart';
import 'agent_session_state.dart';
import '../l10n/l10n.dart';

final sessionMessageIdProvider = Provider<String Function()>(
  (ref) => () {
    final random = Random.secure();
    return 'app-${List.generate(16, (_) => random.nextInt(256).toRadixString(16).padLeft(2, '0')).join()}';
  },
);

class LocalSessionMessage {
  const LocalSessionMessage({
    required this.clientId,
    required this.text,
    required this.at,
    this.receipt,
    this.error,
    this.deliveryUnconfirmed = false,
  });
  final String clientId, text, at;
  final SessionMessage? receipt;
  final String? error;
  final bool deliveryUnconfirmed;
  String get status => error != null ? 'failed' : receipt?.status ?? 'sending';
  String? get reason => error ?? receipt?.reason;
}

class SessionReplyState {
  const SessionReplyState({
    this.draft = '',
    this.messages = const [],
    this.submitting = false,
  });
  final String draft;
  final List<LocalSessionMessage> messages;
  final bool submitting;
  SessionReplyState copyWith({
    String? draft,
    List<LocalSessionMessage>? messages,
    bool? submitting,
  }) => SessionReplyState(
    draft: draft ?? this.draft,
    messages: messages ?? this.messages,
    submitting: submitting ?? this.submitting,
  );
}

/// In-memory drafts survive navigation; connection changes clear their private contents.
/// Polling belongs to the page, so keeping a draft never keeps a transport alive.
class SessionReplyController extends Notifier<SessionReplyState> {
  SessionReplyController(this.id);
  final String id;
  @override
  SessionReplyState build() {
    ref.watch(hubConnectionProvider);
    return const SessionReplyState();
  }

  void draft(String text) {
    if (state.draft != text) state = state.copyWith(draft: text);
  }

  void reconcile(AgentSession session) {
    final receipts = {
      for (final message in session.messages ?? const <SessionMessage>[])
        message.clientMessageId: message,
    };
    final visible = session.turns.map((turn) => turn.messageId).toSet();
    var draft = state.draft;
    final messages = <LocalSessionMessage>[];
    var changed = false;
    for (final local in state.messages) {
      final receipt = receipts[local.clientId];
      if (receipt == null) {
        messages.add(local);
        continue;
      }
      changed = true;
      if ((local.error != null || local.receipt == null) &&
          draft.trim() == local.text) {
        draft = '';
      }
      if (!visible.contains(receipt.messageId)) {
        messages.add(
          LocalSessionMessage(
            clientId: local.clientId,
            text: local.text,
            at: local.at,
            receipt: receipt,
          ),
        );
      }
    }
    if (changed) state = state.copyWith(messages: messages, draft: draft);
  }

  Future<void> send(String text, {String? retryId}) async {
    if (state.submitting) return;
    text = text.trim();
    if (text.isEmpty) return;
    if (text.length > 4000) throw FormatException(tr('m.state.session_reply_state.1'));
    LocalSessionMessage? previous;
    for (final item in state.messages.reversed) {
      if (item.clientId == retryId ||
          retryId == null && item.error != null && item.text == text) {
        previous = item;
        break;
      }
    }
    if (retryId != null && previous == null) return;
    final clientId = previous?.clientId ?? ref.read(sessionMessageIdProvider)();
    final message = LocalSessionMessage(
      clientId: clientId,
      text: text,
      at: previous?.at ?? DateTime.now().toUtc().toIso8601String(),
    );
    final entries = [
      ...state.messages.where((item) => item.clientId != clientId),
      message,
    ];
    state = state.copyWith(
      messages: entries.length > 20
          ? entries.sublist(entries.length - 20)
          : entries,
      submitting: true,
    );
    final connection = ref.read(hubConnectionProvider);
    try {
      final receipt = await ref
          .read(agentSessionRepositoryProvider)
          .send(id, text: text, clientMessageId: clientId)
          .timeout(const Duration(seconds: 30));
      if (!ref.mounted ||
          !identical(connection, ref.read(hubConnectionProvider))) {
        return;
      }
      state = state.copyWith(
        messages: [
          for (final item in state.messages)
            item.clientId == clientId && item.receipt == null
                ? LocalSessionMessage(
                    clientId: clientId,
                    text: text,
                    at: message.at,
                    receipt: receipt,
                  )
                : item,
        ],
        draft: state.draft.trim() == text ? '' : state.draft,
        submitting: false,
      );
    } on Object catch (error) {
      if (ref.mounted &&
          identical(connection, ref.read(hubConnectionProvider))) {
        // A fresh snapshot is authoritative even if the POST response was lost.
        if (!state.messages.any((item) => item.clientId == clientId) ||
            state.messages.any(
              (item) => item.clientId == clientId && item.receipt != null,
            )) {
          state = state.copyWith(submitting: false);
          return;
        }
        state = state.copyWith(
          messages: [
            for (final item in state.messages)
              item.clientId == clientId
                  ? LocalSessionMessage(
                      clientId: clientId,
                      text: text,
                      at: message.at,
                      deliveryUnconfirmed: switch (error) {
                        HubRequestFailed(:final status) => status >= 500,
                        HubException() => false,
                        _ => true,
                      },
                      error: switch (error) {
                        TimeoutException() => tr('m.state.session_reply_state.2'),
                        HubException() ||
                        FormatException() => userFacingError(error),
                        _ => tr('m.state.session_reply_state.3'),
                      },
                    )
                  : item,
          ],
          submitting: false,
        );
      }
      rethrow;
    }
  }
}

final sessionReplyProvider =
    NotifierProvider.family<SessionReplyController, SessionReplyState, String>(
      SessionReplyController.new,
    );

String sessionMessageLabel(String status, String? reason) => switch (status) {
  'sending' => (reason?.isNotEmpty ?? false) ? tr('m.state.session_reply_state.4') : tr('m.state.session_reply_state.5'),
  'delivered' => tr('m.state.session_reply_state.6'),
  'running' => tr('m.state.session_reply_state.7'),
  'waiting_approval' => tr('m.state.session_reply_state.8'),
  'completed' => tr('m.state.session_reply_state.9'),
  'failed' => tr('m.state.session_reply_state.10'),
  _ => tr('m.state.session_reply_state.11'),
};
