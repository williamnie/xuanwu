import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../contract/app_contract.dart';
import '../../data/hub_client.dart';
import '../../data/thread_decision_guard.dart';
import '../../design/theme.dart';
import '../../design/tokens.g.dart';
import '../../design/widgets.dart';
import '../../l10n/l10n.dart';
import '../../state/owner_todo_state.dart';
import 'thread_controls.dart';
import 'subject_receipt_actions.dart';

final _options = FutureProvider.autoDispose.family<Json?, String>((ref, id) async =>
  ref.watch(ownerTodoRepositoryProvider)?.snoozeOptions(id));

class SubjectSnooze extends ConsumerWidget {
  const SubjectSnooze({super.key, required this.cardId});
  final String cardId;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    if (ref.watch(ownerTodoRepositoryProvider) == null) return const SizedBox.shrink();
    return Align(alignment: Alignment.centerLeft, child: ThreadAction(tr('m.subject_snooze.title'), () {
      ref.invalidate(_options(cardId));
      threadSheet<void>(context, tr('m.subject_snooze.title'), (_) => _SnoozeSheet(cardId));
    }));
  }
}

class _SnoozeSheet extends ConsumerStatefulWidget {
  const _SnoozeSheet(this.cardId);
  final String cardId;

  @override
  ConsumerState<_SnoozeSheet> createState() => _SnoozeSheetState();
}

class _SnoozeSheetState extends ConsumerState<_SnoozeSheet> {
  final _time = TextEditingController();
  String? _error, _missingId;
  bool _busy = false, _pending = false;

  @override
  void dispose() { _time.dispose(); super.dispose(); }

  Future<void> _send(Json decision, int? instant, {String? closeId}) async {
    final actions = ref.read(ownerTodoActionsProvider);
    if (_busy || actions == null) return;
    final key = decision['subjectKey'] as String;
    setState(() { _busy = true; _error = null; });
    try {
      final pending = _pending || await actions.pending(key) != null;
      final done = pending ? await actions.lookup(key, closeId: closeId) : await actions.snooze(key, decision['version'] as String, instant);
      if (!mounted) return;
      if (done == true) {
        Navigator.of(context).pop();
      } else {
        setState(() {
          _missingId = null;
          _pending = !(pending && done == false);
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
      final pending = await actions.pending(key).then((id) => id != null, onError: (Object _) => true);
      if (mounted) setState(() { _pending = pending; _error = pending && _missingId == null ? tr('m.owner_todos.pending') : userFacingError(error); });
    } finally { if (mounted) setState(() => _busy = false); }
  }

  Future<void> _custom(Json decision) async {
    final repo = ref.read(ownerTodoRepositoryProvider);
    final words = _time.text.trim().split(RegExp(r'\s+'));
    if (repo == null || words.length != 2) { setState(() => _error = tr('m.owner_todos.reminder_format')); return; }
    try {
      final at = await repo.wallTime(words[0], words[1]);
      if (mounted) await _send(decision, at);
    } catch (error) { if (mounted) setState(() => _error = userFacingError(error)); }
  }

  @override
  Widget build(BuildContext context) {
    final p = context.xw, style = xwText(XwText.sub, color: context.xw.tx2);
    return ref.watch(_options(widget.cardId)).when(
      loading: () => const XwOrb(),
      error: (error, _) => Text(userFacingError(error), style: xwText(XwText.sub, color: p.bad)),
      data: (page) {
        if (page == null) return const SizedBox.shrink();
        final decision = page['decision'] as Json;
        return Column(crossAxisAlignment: CrossAxisAlignment.stretch, spacing: XwSpace.gap, children: [
          Text(page['zone'] as String, style: style),
          if (_error != null) Text(_error!, style: style),
          if (_pending) SubjectReceiptActions(missingId: _missingId, onCheck: _busy ? null : (id) => _send(decision, null, closeId: id))
          else ...[
            for (final item in (page['choices'] as List).cast<Json>())
              XwButton(label: tr('m.subject_snooze.${item['id']}'), expand: false, onPressed: _busy ? null : () => _send(decision, item['until'] as int)),
            TextField(controller: _time, style: style, decoration: InputDecoration(labelText: tr('m.owner_todos.reminder_format'), labelStyle: style)),
            XwButton(label: tr('m.subject_snooze.custom'), expand: false, onPressed: _busy ? null : () => _custom(decision)),
          ],
        ]);
      },
    );
  }
}
