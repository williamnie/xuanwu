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

class TodoSheetBody extends ConsumerWidget {
  const TodoSheetBody({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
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
    Future<void> act(Future<bool> Function() call, String done) async {
      final messenger = ScaffoldMessenger.of(context);
      if (await call()) {
        messenger.showSnackBar(SnackBar(
          backgroundColor: p.s2,
          content: Text(done, style: xwText(XwText.sub, color: p.tx)),
        ));
      }
    }

    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        if (view.error case final error?) note(todoFailure(error), color: p.bad),
        if (view.list.open.isEmpty) note('没有开着的待办。'),
        for (final todo in view.list.open)
          ThreadRow(
            todo.title,
            () => Navigator.pop(context, todo.cardId),
            subtitle: todoMeta(todo),
            leading: Icon(Icons.radio_button_unchecked, color: p.wait),
            trailing: ThreadAction(
              view.busyId == todo.id ? '处理中…' : '完成',
              busy ? null : () => act(() => controller.complete(todo.id), '已完成 · ${todo.title}'),
            ),
          ),
        if (view.list.closed.isNotEmpty) ...[
          const SizedBox(height: XwSpace.gap),
          Padding(
            padding: const EdgeInsets.symmetric(horizontal: 8),
            child: Text('最近 ${view.list.closedDays} 天关掉的', style: xwText(XwText.cap, color: p.tx3)),
          ),
          for (final todo in view.list.closed)
            ThreadRow(
              todo.title,
              null,
              subtitle: [todoMeta(todo), if (todo.closedWhy.isNotEmpty && todo.closedBy != TodoClosedBy.you) todo.closedWhy].join('\n'),
              leading: Icon(
                todo.status == TodoStatus.dismissed ? Icons.remove_circle_outline : Icons.check_circle_outline,
                color: p.tx3,
              ),
              trailing: ThreadAction(
                view.busyId == todo.id ? '处理中…' : '重新打开',
                busy ? null : () => act(() => controller.reopen(todo.id), '已重新打开，回到动态'),
              ),
            ),
        ],
      ],
    );
  }
}
