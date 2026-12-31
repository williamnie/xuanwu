import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../contract/app_contract.dart';
import '../../data/hub_client.dart';
import '../../data/s6_subject_repository.dart';
import '../../data/thread_decision_guard.dart';
import '../../design/theme.dart';
import '../../design/tokens.g.dart';
import '../../design/widgets.dart';
import '../../l10n/l10n.dart';
import '../../state/assistant_name.dart';
import '../../state/owner_todo_state.dart';
import '../../state/s6_subject_state.dart';
import 'subject_receipt_actions.dart';
import 'thread_controls.dart';

typedef _SessionDecision = ({String subjectKey, String version});

final _sessionDecisionProvider = FutureProvider.autoDispose.family<_SessionDecision?, AppCard>((ref, card) async {
  final ownerRepo = ref.watch(ownerTodoRepositoryProvider);
  if (ownerRepo == null || !canCorrectSessionCard(card)) return null;
  try {
    final page = await ownerRepo.snoozeOptions(card.id);
    final decision = page['decision'];
    if (decision is! Map<String, Object?>) return null;
    // 同一会话的下一轮会复用卡号。不能用旧卡处理新问题，也不能拿时间戳冒充操作版本。
    final key = decision['subjectKey'];
    final version = decision['version'];
    if (key is! String || key != 'card:${card.id}' ||
        version is! String || !RegExp(r'^[a-f0-9]{64}$').hasMatch(version)) {
      return null;
    }
    if (card.decisionId != null && decision['decisionId'] != card.decisionId) return null;
    return (subjectKey: key, version: version);
  } on HubRequestFailed catch (error) {
    if (error.status == 400 || error.status == 404) return null;
    rethrow;
  }
});

Future<bool?> showSessionCorrectionSheet(
  BuildContext context,
  AppCard card, {
  VoidCallback? onCorrected,
}) => threadSheet<bool>(
  context,
  tr('m.s6.session_correct_title'),
  (_) => _SessionCorrectionSheet(card: card, onCorrected: onCorrected),
);

class _SessionCorrectionSheet extends ConsumerStatefulWidget {
  const _SessionCorrectionSheet({required this.card, this.onCorrected});
  final AppCard card;
  final VoidCallback? onCorrected;

  @override
  ConsumerState<_SessionCorrectionSheet> createState() => _SessionCorrectionSheetState();
}

class _SessionCorrectionSheetState extends ConsumerState<_SessionCorrectionSheet> {
  String? _error, _missingId, _restoredSlot;
  bool _busy = false, _pending = false;

  Future<void> _restorePending(_SessionDecision decision) async {
    final slot = '${decision.subjectKey}::${decision.version}';
    if (_restoredSlot == slot) return;
    _restoredSlot = slot;
    final actions = ref.read(s6SubjectActionsProvider);
    if (actions == null) return;
    final existing = await actions.pending(decision.subjectKey, slot: decision.version);
    if (!mounted || existing == null) return;
    setState(() => _pending = true);
  }

  Future<void> _submit(
    _SessionDecision decision,
    SessionCorrectionReason? reason, {
    String? closeId,
  }) async {
    final actions = ref.read(s6SubjectActionsProvider);
    if (_busy || actions == null) return;
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      final hasPending = _pending || await actions.pending(decision.subjectKey, slot: decision.version) != null;
      final done = hasPending
          ? await actions.lookup(decision.subjectKey, slot: decision.version, closeId: closeId)
          : await actions.correctSession(decision.subjectKey, decision.version, reason!, slot: decision.version);
      if (!mounted) return;
      if (done == true) {
        widget.onCorrected?.call();
        Navigator.of(context).pop(true);
      } else {
        setState(() {
          _missingId = null;
          _pending = !(hasPending && done == false);
          _error = tr(_pending ? 'm.owner_todos.pending' : 'm.subject_review.withdrawn');
        });
      }
    } on MissingSubjectReceipt catch (missing) {
      if (!mounted) return;
      setState(() {
        _pending = true;
        _missingId = missing.requestId;
        _error = tr('m.subject_review.missing');
      });
    } catch (error) {
      final pending = await actions.pending(decision.subjectKey, slot: decision.version).then((id) => id != null, onError: (Object _) => true);
      if (mounted) {
        setState(() {
          _pending = pending;
          _error = pending && _missingId == null ? tr('m.owner_todos.pending') : userFacingError(error);
        });
      }
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final p = context.xw;
    final name = ref.watch(assistantNameProvider);
    final reasons = <(SessionCorrectionReason, String)>[
      (SessionCorrectionReason.delegate, tr('m.s6.session_delegate', {'name': name})),
      (SessionCorrectionReason.handled, tr('m.s6.session_handled')),
      (SessionCorrectionReason.unneeded, tr('m.s6.session_unneeded')),
      (SessionCorrectionReason.notMine, tr('m.s6.session_not_mine')),
      (SessionCorrectionReason.ignore, tr('m.s6.session_ignore')),
    ];
    return ref.watch(_sessionDecisionProvider(widget.card)).when(
      loading: () => const Center(child: XwOrb()),
      error: (error, _) => Text(userFacingError(error), style: xwText(XwText.sub, color: p.bad)),
      data: (decision) {
        if (decision == null) {
          return Text(tr('m.data.hub_client.6'), style: xwText(XwText.sub, color: p.tx2));
        }
        WidgetsBinding.instance.addPostFrameCallback((_) {
          if (mounted) _restorePending(decision);
        });
        return Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          spacing: XwSpace.gap,
          children: [
            Text(tr('m.s6.session_correct_hint'), style: xwText(XwText.sub, color: p.tx2)),
            if (_error != null) Text(_error!, style: xwText(XwText.sub, color: p.bad)),
            if (_pending)
              SubjectReceiptActions(
                missingId: _missingId,
                onCheck: _busy ? null : (id) => _submit(decision, null, closeId: id),
              )
            else
              for (final (reason, label) in reasons)
                XwButton(
                  label: label,
                  expand: false,
                  onPressed: _busy ? null : () => _submit(decision, reason),
                ),
          ],
        );
      },
    );
  }
}

class UnknownActionsTabView extends ConsumerStatefulWidget {
  const UnknownActionsTabView({
    super.key,
    required this.scrollController,
    required this.rows,
  });

  final ScrollController scrollController;
  final List<UnknownActionRow> rows;

  @override
  ConsumerState<UnknownActionsTabView> createState() => _UnknownActionsTabViewState();
}

class _UnknownActionsTabViewState extends ConsumerState<UnknownActionsTabView> {
  bool _showQuiet = false;
  final _busyKeys = <String>{};
  final _pendingKeys = <String>{};
  final _missingIds = <String, String?>{};
  final _errors = <String, String>{};

  @override
  void initState() {
    super.initState();
    _restorePending();
  }

  @override
  void didUpdateWidget(covariant UnknownActionsTabView oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.rows != widget.rows) _restorePending();
  }

  Future<void> _restorePending() async {
    final actions = ref.read(s6SubjectActionsProvider);
    if (actions == null) return;
    final restored = <String>{};
    for (final row in widget.rows) {
      if (await actions.pending(row.subjectKey) != null) restored.add(row.subjectKey);
    }
    if (!mounted) return;
    final changed = restored.any((k) => !_pendingKeys.contains(k));
    if (changed) setState(() => _pendingKeys.addAll(restored));
  }

  String _formatClock(int? ms) {
    if (ms == null) return '';
    final dt = DateTime.fromMillisecondsSinceEpoch(ms).toLocal();
    final hh = dt.hour.toString().padLeft(2, '0');
    final mm = dt.minute.toString().padLeft(2, '0');
    return '${dt.month}/${dt.day} $hh:$mm';
  }

  Future<void> _ack(
    UnknownActionRow row,
    UnknownActionDisposition? disposition, {
    String? closeId,
  }) async {
    final actions = ref.read(s6SubjectActionsProvider);
    if (actions == null || _busyKeys.contains(row.subjectKey)) return;
    setState(() {
      _busyKeys.add(row.subjectKey);
      _errors.remove(row.subjectKey);
    });
    try {
      final hasPending = _pendingKeys.contains(row.subjectKey) || await actions.pending(row.subjectKey) != null;
      final done = hasPending
          ? await actions.lookup(row.subjectKey, closeId: closeId)
          : await actions.ackUnknown(row.subjectKey, row.version, disposition!);
      if (!mounted) return;
      if (done == true) {
        setState(() {
          _pendingKeys.remove(row.subjectKey);
          _missingIds.remove(row.subjectKey);
        });
      } else {
        final stillPending = !(hasPending && done == false);
        setState(() {
          _missingIds.remove(row.subjectKey);
          if (stillPending) {
            _pendingKeys.add(row.subjectKey);
          } else {
            _pendingKeys.remove(row.subjectKey);
          }
          _errors[row.subjectKey] = tr(stillPending ? 'm.owner_todos.pending' : 'm.subject_review.withdrawn');
        });
      }
    } on MissingSubjectReceipt catch (missing) {
      if (!mounted) return;
      setState(() {
        _pendingKeys.add(row.subjectKey);
        _missingIds[row.subjectKey] = missing.requestId;
        _errors[row.subjectKey] = tr('m.subject_review.missing');
      });
    } catch (error) {
      final stillPending = await actions.pending(row.subjectKey).then((id) => id != null, onError: (Object _) => true);
      if (mounted) {
        setState(() {
          if (stillPending) _pendingKeys.add(row.subjectKey);
          _errors[row.subjectKey] = stillPending && _missingIds[row.subjectKey] == null
              ? tr('m.owner_todos.pending')
              : userFacingError(error);
        });
      }
    } finally {
      if (mounted) setState(() => _busyKeys.remove(row.subjectKey));
    }
  }

  Widget _card(BuildContext context, UnknownActionRow row) {
    final p = context.xw;
    final name = ref.watch(assistantNameProvider);
    final busy = _busyKeys.contains(row.subjectKey);
    final pending = _pendingKeys.contains(row.subjectKey);
    final error = _errors[row.subjectKey];
    final clock = _formatClock(row.at);
    final meta = [row.ref, if (clock.isNotEmpty) clock].join(' · ');
    final statusTag = switch (row.disposition) {
      UnknownActionDisposition.folded => tr('m.s6.unknown_folded_tag'),
      UnknownActionDisposition.handled => tr('m.s6.unknown_handled_tag'),
      UnknownActionDisposition.open => null,
    };
    return XwCard(
      key: ValueKey('unknown-action-${row.ref}'),
      head: XwCardHead(
        tone: CardTone.wait,
        icon: Icons.sync_rounded,
        label: tr('m.s6.unknown_tab'),
        trailing: Text(meta, style: xwText(XwText.cap, color: p.tx3, mono: true)),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Text(row.title, style: xwText(XwText.h, weight: FontWeight.w700, color: p.tx)),
          if (statusTag != null) ...[
            const SizedBox(height: 6),
            Text(statusTag, style: xwText(XwText.cap, color: p.wait, weight: FontWeight.w600)),
          ],
          if (row.evidenceSummary case final summary? when summary.isNotEmpty) ...[
            const SizedBox(height: 6),
            Text(summary, style: xwText(XwText.sub, color: p.tx2)),
          ],
          const SizedBox(height: 6),
          Text(
            tr('m.s6.unknown_no_resend_hint', {'name': name}),
            style: xwText(XwText.cap, color: p.tx3),
          ),
          if (error != null) ...[
            const SizedBox(height: 6),
            Text(error, style: xwText(XwText.cap, color: p.bad)),
          ],
          const SizedBox(height: 8),
          if (pending)
            SubjectReceiptActions(
              missingId: _missingIds[row.subjectKey],
              onCheck: busy ? null : (id) => _ack(row, null, closeId: id),
            )
          else
            Wrap(
              spacing: XwSpace.gap,
              runSpacing: 4,
              children: [
                if (row.disposition == UnknownActionDisposition.open) ...[
                  ThreadAction(
                    tr('m.s6.unknown_fold'),
                    busy ? null : () => _ack(row, UnknownActionDisposition.folded),
                    pill: true,
                  ),
                  ThreadAction(
                    tr('m.s6.unknown_handled'),
                    busy ? null : () => _ack(row, UnknownActionDisposition.handled),
                    pill: true,
                  ),
                ] else
                  ThreadAction(
                    tr('m.s6.unknown_reopen'),
                    busy ? null : () => _ack(row, UnknownActionDisposition.open),
                    pill: true,
                  ),
              ],
            ),
        ],
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final p = context.xw;
    final open = [for (final row in widget.rows) if (row.disposition == UnknownActionDisposition.open) row];
    final quiet = [for (final row in widget.rows) if (row.disposition != UnknownActionDisposition.open) row];
    if (open.isEmpty && quiet.isEmpty) {
      return ListView(
        controller: widget.scrollController,
        padding: const EdgeInsets.symmetric(horizontal: XwSpace.cardPad, vertical: 48),
        children: [
          Center(
            child: Text(
              tr('m.s6.unknown_empty'),
              textAlign: TextAlign.center,
              style: xwText(XwText.sub, color: p.tx3),
            ),
          ),
        ],
      );
    }
    return ListView(
      controller: widget.scrollController,
      padding: const EdgeInsets.all(XwSpace.cardPad),
      children: [
        for (final row in open) ...[
          _card(context, row),
          const SizedBox(height: XwSpace.gap),
        ],
        if (quiet.isNotEmpty) ...[
          ThreadRow(
            tr('m.s6.unknown_quiet_toggle', {'n': quiet.length}),
            () => setState(() => _showQuiet = !_showQuiet),
            trailing: Icon(
              _showQuiet ? Icons.expand_less_rounded : Icons.expand_more_rounded,
              color: p.tx3,
            ),
          ),
          if (_showQuiet) ...[
            const SizedBox(height: XwSpace.gap),
            for (final row in quiet) ...[
              _card(context, row),
              const SizedBox(height: XwSpace.gap),
            ],
          ],
        ],
      ],
    );
  }
}

class SessionCorrectionsSection extends ConsumerStatefulWidget {
  const SessionCorrectionsSection({super.key, required this.rows});
  final List<SessionCorrectionRow> rows;

  @override
  ConsumerState<SessionCorrectionsSection> createState() => _SessionCorrectionsSectionState();
}

class _SessionCorrectionsSectionState extends ConsumerState<SessionCorrectionsSection> {
  final _busyKeys = <String>{};
  final _pendingKeys = <String>{};
  final _missingIds = <String, String?>{};
  final _errors = <String, String>{};

  String _rowKey(SessionCorrectionRow row) => '${row.subjectKey}::${row.version}';

  @override
  void initState() {
    super.initState();
    _restorePending();
  }

  @override
  void didUpdateWidget(covariant SessionCorrectionsSection oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.rows != widget.rows) _restorePending();
  }

  Future<void> _restorePending() async {
    final actions = ref.read(s6SubjectActionsProvider);
    if (actions == null) return;
    final restored = <String>{};
    for (final row in widget.rows) {
      if (await actions.pending(row.subjectKey, slot: row.version) != null) {
        restored.add(_rowKey(row));
      }
    }
    if (!mounted) return;
    final changed = restored.any((k) => !_pendingKeys.contains(k));
    if (changed) setState(() => _pendingKeys.addAll(restored));
  }

  String _reasonLabel(SessionCorrectionReason reason, String name) => switch (reason) {
    SessionCorrectionReason.handled => tr('m.s6.session_reason_handled'),
    SessionCorrectionReason.unneeded => tr('m.s6.session_reason_unneeded'),
    SessionCorrectionReason.notMine => tr('m.s6.session_reason_not_mine'),
    SessionCorrectionReason.ignore => tr('m.s6.session_reason_ignore'),
    SessionCorrectionReason.delegate => tr('m.s6.session_reason_delegate', {'name': name}),
    SessionCorrectionReason.undo => tr('m.s6.session_undo'),
  };

  Future<void> _undo(SessionCorrectionRow row, {String? closeId}) async {
    final actions = ref.read(s6SubjectActionsProvider);
    final key = _rowKey(row);
    if (actions == null || _busyKeys.contains(key)) return;
    setState(() {
      _busyKeys.add(key);
      _errors.remove(key);
    });
    try {
      final hasPending = _pendingKeys.contains(key) || await actions.pending(row.subjectKey, slot: row.version) != null;
      final done = hasPending
          ? await actions.lookup(row.subjectKey, slot: row.version, closeId: closeId)
          : await actions.correctSession(row.subjectKey, row.version, SessionCorrectionReason.undo, slot: row.version);
      if (!mounted) return;
      if (done == true) {
        setState(() {
          _pendingKeys.remove(key);
          _missingIds.remove(key);
        });
      } else {
        final stillPending = !(hasPending && done == false);
        setState(() {
          _missingIds.remove(key);
          if (stillPending) {
            _pendingKeys.add(key);
          } else {
            _pendingKeys.remove(key);
          }
          _errors[key] = tr(stillPending ? 'm.owner_todos.pending' : 'm.subject_review.withdrawn');
        });
      }
    } on MissingSubjectReceipt catch (missing) {
      if (!mounted) return;
      setState(() {
        _pendingKeys.add(key);
        _missingIds[key] = missing.requestId;
        _errors[key] = tr('m.subject_review.missing');
      });
    } catch (error) {
      final stillPending = await actions.pending(row.subjectKey, slot: row.version).then((id) => id != null, onError: (Object _) => true);
      if (mounted) {
        setState(() {
          if (stillPending) _pendingKeys.add(key);
          _errors[key] = stillPending && _missingIds[key] == null
              ? tr('m.owner_todos.pending')
              : userFacingError(error);
        });
      }
    } finally {
      if (mounted) setState(() => _busyKeys.remove(key));
    }
  }

  @override
  Widget build(BuildContext context) {
    if (widget.rows.isEmpty) return const SizedBox.shrink();
    final p = context.xw;
    final name = ref.watch(assistantNameProvider);
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Padding(
          padding: const EdgeInsets.only(bottom: 8),
          child: Text(
            tr('m.s6.session_corrections_title'),
            style: xwText(XwText.cap, color: p.tx3, weight: FontWeight.w700),
          ),
        ),
        for (final row in widget.rows) ...[
          Builder(builder: (context) {
            final key = _rowKey(row);
            final busy = _busyKeys.contains(key);
            final pending = _pendingKeys.contains(key);
            return XwCard(
              key: ValueKey('session-correction-${row.subjectKey}-${row.version}'),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  Row(
                    children: [
                      Expanded(
                        child: Column(
                          crossAxisAlignment: CrossAxisAlignment.start,
                          children: [
                            Text(
                              (row.title ?? '').isNotEmpty ? row.title! : row.subjectKey,
                              maxLines: 2,
                              overflow: TextOverflow.ellipsis,
                              style: xwText(XwText.sub, color: p.tx, weight: FontWeight.w600),
                            ),
                            const SizedBox(height: 2),
                            Text(
                              _reasonLabel(row.reason, name),
                              style: xwText(XwText.cap, color: p.tx3),
                            ),
                          ],
                        ),
                      ),
                      const SizedBox(width: 8),
                      if (!pending)
                        ThreadAction(
                          tr('m.s6.session_undo'),
                          busy ? null : () => _undo(row),
                          pill: true,
                        ),
                    ],
                  ),
                  if (_errors[key] case final err?) ...[
                    const SizedBox(height: 6),
                    Text(err, style: xwText(XwText.cap, color: p.bad)),
                  ],
                  if (pending) ...[
                    const SizedBox(height: 8),
                    SubjectReceiptActions(
                      missingId: _missingIds[key],
                      onCheck: busy ? null : (id) => _undo(row, closeId: id),
                    ),
                  ],
                ],
              ),
            );
          }),
          const SizedBox(height: XwSpace.gap),
        ],
      ],
    );
  }
}
