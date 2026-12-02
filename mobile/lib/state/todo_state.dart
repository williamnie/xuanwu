import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../app/providers.dart';
import '../contract/app_contract.dart';
import '../data/hub_client.dart';
import '../l10n/l10n.dart';

/// 待办面板（2026-11-23）：开着的和最近关掉的待办。开着的在动态里另有「待办」卡（只当提醒，不算「等你」）；
/// 关掉的只在这里看得到，关错了可以重新打开。页面不直接发请求：经 [TodoApi]，测试可替换。
abstract class TodoApi {
  Future<AppTodoList> load();
  Future<void> complete(int id);
  Future<void> dismiss(int id);
  Future<void> reopen(int id);
}

class HubTodoApi implements TodoApi {
  HubTodoApi(this.connection);
  final HubConnection connection;

  Future<T> _run<T>(Future<T> Function(HubClient client) call) async {
    final client = HubClient(connection);
    try {
      return await call(client);
    } finally {
      client.close();
    }
  }

  @override
  Future<AppTodoList> load() => _run((client) async => AppTodoList.fromJson(await client.getJson('/api/app/todos')));
  @override
  Future<void> complete(int id) => _run((client) => client.postJson('/api/app/todos/$id/complete', {}));
  @override
  Future<void> dismiss(int id) => _run((client) => client.postJson('/api/app/todos/$id/dismiss', {}));
  @override
  Future<void> reopen(int id) => _run((client) => client.postJson('/api/app/todos/$id/reopen', {}));
}

final todoApiProvider = Provider<TodoApi?>((ref) {
  final connection = ref.watch(hubConnectionProvider);
  return connection == null ? null : HubTodoApi(connection);
});

/// 面板看到的状态：最近一次读到的列表、正在处理的那条、最近一次失败（失败时列表不变）。
class TodoView {
  const TodoView(this.list, {this.busyId, this.error});
  final AppTodoList list;
  final int? busyId;
  final Object? error;
}

class TodoController extends AsyncNotifier<TodoView?> {
  @override
  Future<TodoView?> build() async {
    final list = await ref.watch(todoApiProvider)?.load();
    return list == null ? null : TodoView(list);
  }

  Future<void> reload() async {
    final api = ref.read(todoApiProvider);
    if (api == null) return;
    final view = state.value;
    try {
      final list = await api.load();
      if (ref.mounted) state = AsyncData(TodoView(list));
    } catch (error) {
      if (!ref.mounted) return;
      state = view == null ? AsyncError(error, StackTrace.current) : AsyncData(TodoView(view.list, error: error));
    }
  }

  Future<bool> _apply(int id, Future<void> Function(TodoApi api) call) async {
    final api = ref.read(todoApiProvider);
    final view = state.value;
    if (api == null || view == null || view.busyId != null) return false;
    state = AsyncData(TodoView(view.list, busyId: id));
    try {
      await call(api);
      final list = await api.load();
      if (ref.mounted) state = AsyncData(TodoView(list));
      return true;
    } catch (error) {
      // 409：别处已经处理过，读一次最新的列表，提示仍然保留。
      final list = await api.load().catchError((_) => view.list);
      if (ref.mounted) state = AsyncData(TodoView(list, error: error));
      return false;
    }
  }

  Future<bool> complete(int id) => _apply(id, (api) => api.complete(id));
  Future<bool> dismiss(int id) => _apply(id, (api) => api.dismiss(id));
  Future<bool> reopen(int id) => _apply(id, (api) => api.reopen(id));
}

final todoControllerProvider = AsyncNotifierProvider<TodoController, TodoView?>(TodoController.new);

/// 一行的说明文字：来源 · 时间；关掉的再加「已办 / 已忽略 · 怎么关的」。
String todoMeta(AppTodo todo, {DateTime? now}) {
  final clock = now ?? DateTime.now();
  String when(DateTime time) {
    final local = time.toLocal();
    String two(int v) => v.toString().padLeft(2, '0');
    final today = local.year == clock.year && local.month == clock.month && local.day == clock.day;
    return today ? '${two(local.hour)}:${two(local.minute)}' : tr('m.state.todo_state.1', {'month': local.month, 'day': local.day});
  }

  final chat = todo.chat?.label;
  if (todo.isOpen) return [?chat, when(todo.createdAtTime)].join(' · ');
  final how = switch (todo.closedBy) {
    TodoClosedBy.you => tr('m.state.todo_state.2'),
    TodoClosedBy.reply => tr('m.state.todo_state.3'),
    TodoClosedBy.tell => tr('m.state.todo_state.4'),
    TodoClosedBy.unknown => null,
  };
  return [
    todo.status == TodoStatus.dismissed ? tr('m.state.todo_state.5') : tr('m.state.todo_state.6'),
    ?how,
    ?chat,
    when(todo.closedAtTime ?? todo.createdAtTime),
  ].join(' · ');
}

String todoFailure(Object error) => switch (error) {
  HubRequestFailed(status: 409) => tr('m.state.todo_state.7'),
  HubRequestFailed(status: 404) => tr('m.state.todo_state.8'),
  HubException(:final message) => message,
  _ => tr('m.state.todo_state.9'),
};
