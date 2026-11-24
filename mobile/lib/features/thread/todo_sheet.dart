import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../contract/app_contract.dart';
import '../../design/theme.dart';
import '../../design/tokens.g.dart';
import '../../state/todo_state.dart';
import 'thread_controls.dart';

/// 动态头部「待办」打开的底部面板：开着的（可完成，点一行回到动态里那张卡）和最近关掉的（可重新打开）。
/// 返回要在动态里定位的卡片 id。
Future<String?> showTodoSheet(BuildContext context, WidgetRef ref) {
  ref.invalidate(todoControllerProvider);
  return threadSheet<String>(context, '待办', (sheet) => const TodoSheetBody());
}

class TodoSheetBody extends ConsumerStatefulWidget {
  const TodoSheetBody({super.key});
  @override
  ConsumerState<TodoSheetBody> createState() => _TodoSheetBodyState();
}

class _TodoSheetBodyState extends ConsumerState<TodoSheetBody> {
  /// 刚做完的一步和它的撤销，四秒后消失。放在面板里而不是 SnackBar：SnackBar 在面板遮罩下面点不到。
  (String, Future<bool> Function())? _undo;
  Timer? _undoTimer;

  @override
  void dispose() {
    _undoTimer?.cancel();
    super.dispose();
  }

  void _offerUndo((String, Future<bool> Function())? undo) {
    _undoTimer?.cancel();
    setState(() => _undo = undo);
    if (undo != null) _undoTimer = Timer(const Duration(seconds: 4), () => _offerUndo(null));
  }

  @override
  Widget build(BuildContext context) {
    final p = context.xw;
    final async = ref.watch(todoControllerProvider);
    final controller = ref.read(todoControllerProvider.notifier);
    Widget note(String text, {Color? color}) => Padding(
      padding: const EdgeInsets.symmetric(vertical: 6, horizontal: 8),
      child: Text(text, style: xwText(XwText.sub, color: color ?? p.tx2)),
    );

    final view = async.value;
    if (view == null) {
      return async.hasError
          ? Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                note('读不到待办：${todoFailure(async.error!)}', color: p.bad),
                ThreadAction('重试', controller.reload),
              ],
            )
          : async.isLoading
          ? note('正在读…')
          : note('连上电脑后才能看待办。');
    }
    final busy = view.busyId != null;
    Future<void> act(Future<bool> Function() call, String done, Future<bool> Function() undo) async {
      _offerUndo(null);
      if (await call() && mounted) _offerUndo((done, undo));
    }

    void complete(AppTodo t) => act(() => controller.complete(t.id), '已完成 · ${t.title}', () => controller.reopen(t.id));
    void dismiss(AppTodo t) => act(() => controller.dismiss(t.id), '已忽略 · ${t.title}', () => controller.reopen(t.id));
    void reopen(AppTodo t) => act(
      () => controller.reopen(t.id),
      '已重新打开，回到动态',
      () => t.status == TodoStatus.dismissed ? controller.dismiss(t.id) : controller.complete(t.id),
    );

    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        if (view.error case final error?) note(todoFailure(error), color: p.bad),
        if (_undo case (final done, final undo)?)
          Container(
            margin: const EdgeInsets.only(bottom: XwSpace.gap),
            padding: const EdgeInsets.only(left: 8, right: 4),
            decoration: BoxDecoration(color: p.s2, borderRadius: BorderRadius.circular(XwRadius.inner)),
            child: Row(
              children: [
                Expanded(child: Text(done, maxLines: 1, overflow: TextOverflow.ellipsis, style: xwText(XwText.sub, color: p.tx))),
                ThreadAction('撤销', busy ? null : () {
                  _offerUndo(null);
                  undo();
                }),
              ],
            ),
          ),
        if (view.list.open.isEmpty) note('没有开着的待办。'),
        for (final todo in view.list.open)
          _TodoSwipe(
            todo: todo,
            enabled: !busy,
            right: ('完成', () => complete(todo)),
            left: ('忽略', () => dismiss(todo)),
            child: ThreadRow(
              todo.title,
              () => Navigator.pop(context, todo.cardId),
              subtitle: view.busyId == todo.id ? '处理中…' : todoMeta(todo),
              leading: _TodoToggle(
                icon: Icons.radio_button_unchecked,
                color: p.wait,
                label: '完成',
                onTap: busy ? null : () => complete(todo),
              ),
            ),
          ),
        if (view.list.closed.isNotEmpty) ...[
          const SizedBox(height: XwSpace.gap),
          Padding(
            padding: const EdgeInsets.symmetric(horizontal: 8),
            child: Text('最近 ${view.list.closedDays} 天关掉的', style: xwText(XwText.cap, color: p.tx3)),
          ),
          for (final todo in view.list.closed)
            _TodoSwipe(
              todo: todo,
              enabled: !busy,
              right: ('重新打开', () => reopen(todo)),
              left: ('重新打开', () => reopen(todo)),
              child: ThreadRow(
                todo.title,
                null,
                subtitle: view.busyId == todo.id
                    ? '处理中…'
                    : [todoMeta(todo), if (todo.closedWhy.isNotEmpty && todo.closedBy != TodoClosedBy.you) todo.closedWhy].join('\n'),
                leading: _TodoToggle(
                  icon: todo.status == TodoStatus.dismissed ? Icons.remove_circle_outline : Icons.check_circle_outline,
                  color: p.tx3,
                  label: '重新打开',
                  onTap: busy ? null : () => reopen(todo),
                ),
              ),
            ),
        ],
      ],
    );
  }
}

/// 行首圆圈就是开关：点空心圆完成，点已办 / 已忽略的图标重新打开（44px 触区）。
class _TodoToggle extends StatelessWidget {
  const _TodoToggle({required this.icon, required this.color, required this.label, required this.onTap});
  final IconData icon;
  final Color color;
  final String label;
  final VoidCallback? onTap;
  @override
  Widget build(BuildContext context) => Semantics(
    button: true,
    label: label,
    enabled: onTap != null,
    excludeSemantics: true,
    child: InkResponse(
      onTap: onTap,
      radius: XwSize.touch / 2,
      child: SizedBox.square(dimension: XwSize.touch, child: Icon(icon, color: color)),
    ),
  );
}

/// 左右滑：开着的右滑完成、左滑忽略；关掉的任一方向重新打开。滑到底只触发动作，
/// 行本身由刷新后的列表移走（与动态卡片的收起手势同一做法）。
class _TodoSwipe extends StatelessWidget {
  const _TodoSwipe({required this.todo, required this.enabled, required this.right, required this.left, required this.child});
  final AppTodo todo;
  final bool enabled;
  final (String, VoidCallback) right, left;
  final Widget child;

  @override
  Widget build(BuildContext context) {
    final p = context.xw;
    Widget bg(String label, Alignment alignment) => Container(
      alignment: alignment,
      padding: const EdgeInsets.symmetric(horizontal: XwSpace.gutter),
      decoration: BoxDecoration(color: p.s2, borderRadius: BorderRadius.circular(XwRadius.inner)),
      child: Text(label, style: xwText(XwText.body, color: p.tx2, weight: FontWeight.w700)),
    );
    return Dismissible(
      key: ValueKey('todo-swipe-${todo.id}-${todo.status.name}'),
      direction: enabled ? DismissDirection.horizontal : DismissDirection.none,
      background: bg(right.$1, Alignment.centerLeft),
      secondaryBackground: bg(left.$1, Alignment.centerRight),
      confirmDismiss: (direction) async {
        (direction == DismissDirection.startToEnd ? right : left).$2();
        return false;
      },
      child: child,
    );
  }
}
