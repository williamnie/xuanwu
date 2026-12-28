import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../contract/app_contract.dart';
import '../../contract/owner_todos.dart';
import '../../data/hub_client.dart';
import '../../data/thread_decision_guard.dart';
import '../../design/theme.dart';
import '../../design/tokens.g.dart';
import '../../design/widgets.dart';
import '../../l10n/l10n.dart';
import '../../state/owner_todo_state.dart';
import '../../state/assistant_name.dart';
import 'thread_controls.dart';
import 'subject_receipt_actions.dart';

Future<void> showOwnerTodos(BuildContext context) => threadSheet<void>(
  context,
  tr('m.owner_todos.today'),
  (_) => const OwnerTodoSheet(),
);

class OwnerTodoSheet extends ConsumerStatefulWidget {
  const OwnerTodoSheet({super.key});

  @override
  ConsumerState<OwnerTodoSheet> createState() => _OwnerTodoSheetState();
}

class _OwnerTodoSheetState extends ConsumerState<OwnerTodoSheet> {
  String _view = 'today';
  final _title = TextEditingController(),
      _day = TextEditingController(),
      _reminder = TextEditingController();
  OwnerTodo? _editing;
  String? _repeat, _message, _pendingKey, _missingId;
  bool _busy = false, _submittedHere = false;

  @override
  void dispose() {
    _title.dispose();
    _day.dispose();
    _reminder.dispose();
    super.dispose();
  }

  Future<void> _apply(String key, String version, Json patch) async {
    final actions = ref.read(ownerTodoActionsProvider);
    if (_busy || actions == null) return;
    setState(() {
      _busy = true;
      _message = null;
      _submittedHere = false;
    });
    try {
      if (await actions.pending(key) != null) {
        if (mounted) {
          setState(() {
            _pendingKey = key;
            _message = tr('m.owner_todos.pending');
          });
        }
        return;
      }
      _submittedHere = true;
      final ok = await actions.change(key, version, patch);
      if (!mounted) return;
      if (ok) {
        _title.clear();
        setState(() {
          _editing = null;
          _pendingKey = null;
        });
        ref.invalidate(ownerTodoListProvider(_view));
      } else {
        setState(() => _pendingKey = key);
      }
    } catch (error) {
      final pending = await actions
          .pending(key)
          .then((id) => id != null, onError: (Object _) => true);
      if (!mounted) return;
      setState(() {
        _pendingKey = pending ? key : null;
        _message = pending
            ? tr('m.owner_todos.pending')
            : userFacingError(error);
      });
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _lookup(String? closeId) async {
    final actions = ref.read(ownerTodoActionsProvider), key = _pendingKey;
    if (actions == null || key == null || _busy) return;
    setState(() => _busy = true);
    try {
      final ok = await actions.lookup(key, closeId: closeId);
      if (!mounted) return;
      setState(() {
        _missingId = null;
        _message = tr(switch (ok) {
          true => 'm.owner_todos.accepted',
          false => 'm.subject_review.withdrawn',
          null => 'm.owner_todos.pending',
        });
        if (ok != null) _pendingKey = null;
        // 重开后这次填写的内容可能和原编号无关。
        if (ok == true && _submittedHere) {
          _title.clear();
          _editing = null;
        }
      });
      if (ok == true) ref.invalidate(ownerTodoListProvider(_view));
    } on MissingSubjectReceipt catch (missing) {
      if (!mounted) return;
      setState(() {
        _missingId = missing.requestId;
        _message = tr('m.subject_review.missing');
      });
    } catch (error) {
      if (mounted) setState(() => _message = userFacingError(error));
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  void _edit(OwnerTodo row) => setState(() {
    _editing = row;
    _title.text = row.title;
    _day.text = row.day ?? '';
    _reminder.text = row.remindWall ?? '';
    _repeat = row.repeat;
  });

  Future<void> _save(OwnerTodo row) async {
    final title = _title.text.trim(),
        day = _day.text.trim(),
        reminder = _reminder.text.trim();
    final patch = <String, Object?>{
      'op': 'edit',
      'title': title,
      'day': day.isEmpty ? null : day,
      'repeat': _repeat,
    };
    try {
      if (reminder != (row.remindWall ?? '')) {
        final words = reminder.split(RegExp(r'\s+'));
        final repo = ref.read(ownerTodoRepositoryProvider);
        if (reminder.isNotEmpty && (words.length != 2 || repo == null)) {
          setState(() => _message = tr('m.owner_todos.reminder_format'));
          return;
        }
        patch['remindAt'] = reminder.isEmpty
            ? null
            : await repo!.wallTime(words[0], words[1]);
      }
      if (mounted) await _apply(row.key, row.version, patch);
    } catch (error) {
      if (mounted) setState(() => _message = userFacingError(error));
    }
  }

  @override
  Widget build(BuildContext context) {
    final p = context.xw;
    final value = ref.watch(ownerTodoListProvider(_view)), data = value.value;
    final row = _editing,
        disabled = _busy || _pendingKey != null,
        style = xwText(XwText.sub, color: p.tx);
    Widget input(
      TextEditingController controller,
      String key, {
      int? maxLength,
    }) => TextField(
      controller: controller,
      enabled: !disabled,
      maxLength: maxLength,
      style: style,
      decoration: InputDecoration(
        labelText: tr(key),
        labelStyle: style,
        counterText: '',
      ),
    );
    Widget action(
      String label,
      VoidCallback? tap, [
      Map<String, Object?> vars = const {},
    ]) => XwButton(
      label: tr(label, vars),
      onPressed: disabled ? null : tap,
      expand: false,
    );
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      spacing: XwSpace.gap,
      children: [
        Wrap(
          spacing: XwSpace.gap,
          runSpacing: XwSpace.gap,
          children: [
            for (final view in ['today', 'upcoming', 'undated'])
              ChoiceChip(
                label: Text(tr('m.owner_todos.$view'), style: style),
                selected: _view == view,
                  shape: const StadiumBorder(),
                  selectedColor: p.tabOn,
                  checkmarkColor: p.tx,
                onSelected: disabled
                    ? null
                    : (_) => setState(() {
                        _view = view;
                        _editing = null;
                      }),
              ),
          ],
        ),
        if (_message != null)
          Text(_message!, style: xwText(XwText.sub, color: p.tx2)),
        if (_pendingKey != null)
          SubjectReceiptActions(missingId: _missingId, onCheck: _busy ? null : _lookup),
        if (row != null) ...[
          input(_title, 'm.owner_todos.title', maxLength: 200),
          input(_day, 'm.owner_todos.day', maxLength: 10),
          input(_reminder, 'm.owner_todos.reminder_format', maxLength: 16),
          DropdownButtonFormField<String>(
            initialValue: _repeat ?? '',
            style: style,
            decoration: InputDecoration(
              labelText: tr('m.owner_todos.repeat'),
              labelStyle: style,
            ),
            items: [
              for (final key in ['', 'daily', 'weekly', 'monthly'])
                DropdownMenuItem(
                  value: key,
                  child: Text(tr('m.owner_todos.repeat_$key'), style: style),
                ),
            ],
            onChanged: disabled
                ? null
                : (value) =>
                      setState(() => _repeat = value == '' ? null : value),
          ),
          Wrap(
            spacing: XwSpace.gap,
            children: [
              action('m.owner_todos.save', () => _save(row)),
              action(
                'm.owner_todos.cancel',
                () => setState(() {
                  _editing = null;
                  _title.clear();
                }),
              ),
            ],
          ),
        ] else if (data != null) ...[
          if (_view == 'today') ...[
            input(_title, 'm.owner_todos.title', maxLength: 200),
            action('m.owner_todos.create', () {
              final title = _title.text.trim();
              if (title.isNotEmpty) {
                _apply('todo:new', '0', {
                  'op': 'create',
                  'title': title,
                  'day': data.today,
                });
              }
            }),
          ],
          if (data.todos.isEmpty) Text(tr('m.owner_todos.empty'), style: style),
          for (final todo in data.todos)
            XwCard(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(
                    todo.title,
                    style: xwText(
                      XwText.body,
                      color: p.tx,
                      weight: FontWeight.w700,
                    ),
                  ),
                  Text(
                    [
                      todo.day,
                      todo.dayEnd,
                      todo.remindWall,
                      if (todo.nudge) tr('m.owner_todos.nudge'),
                    ].whereType<String>().join(' · '),
                    style: style,
                  ),
                  Wrap(
                    spacing: XwSpace.gap,
                    runSpacing: XwSpace.gap,
                    children: [
                      action(
                        'm.owner_todos.complete',
                        () =>
                            _apply(todo.key, todo.version, {'op': 'complete'}),
                      ),
                      action('m.owner_todos.edit', () => _edit(todo)),
                      action(
                        'm.owner_todos.delegate',
                        () =>
                            _apply(todo.key, todo.version, {'op': 'delegate'}),
                        {'agent': ref.watch(assistantNameProvider)},
                      ),
                      action(
                        todo.linked
                            ? 'm.owner_todos.remove_step'
                            : 'm.owner_todos.remove',
                        () => _apply(todo.key, todo.version, {
                          'op': 'remove',
                          if (todo.linked) 'scope': 'step',
                        }),
                      ),
                    ],
                  ),
                ],
              ),
            ),
        ] else if (value.hasError)
          Text(
            userFacingError(value.error!),
            style: xwText(XwText.sub, color: p.bad),
          )
        else
          const Center(child: XwOrb()),
      ],
    );
  }
}
