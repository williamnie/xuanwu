import 'dart:convert';
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:xuanwu_mobile/contract/app_contract.dart';
import 'package:xuanwu_mobile/data/feed_repository.dart';
import 'package:xuanwu_mobile/data/hub_client.dart';
import 'package:xuanwu_mobile/state/todo_state.dart';

import 'fixtures/thread_screen_harness.dart';

/// 动态头部的待办面板（2026-11-23）。全部为构造数据。
class FakeTodoApi implements TodoApi {
  FakeTodoApi() : list = AppTodoList.fromJson(jsonDecode(File('contract/fixtures/todo_list.json').readAsStringSync()) as Json);
  AppTodoList list;
  final calls = <String>[];
  bool conflict = false;

  AppTodo _with(AppTodo todo, TodoStatus status, {TodoClosedBy by = TodoClosedBy.you}) => AppTodo.fromJson({
    ...todo.toJson(), 'status': status.name, 'closed_by': status == TodoStatus.open ? '' : by.wire,
    'closed_at': status == TodoStatus.open ? null : '2026-11-23T08:00:00.000Z',
  });

  void _move(int id, TodoStatus status) {
    final all = [...list.open, ...list.closed];
    final todo = _with(all.firstWhere((t) => t.id == id), status);
    final rest = all.where((t) => t.id != id);
    list = AppTodoList(
      [if (status == TodoStatus.open) todo, ...rest.where((t) => t.isOpen)],
      [if (status != TodoStatus.open) todo, ...rest.where((t) => !t.isOpen)],
      list.closedDays,
    );
  }

  @override
  Future<AppTodoList> load() async => list;
  @override
  Future<void> complete(int id) async {
    calls.add('complete:$id');
    if (conflict) throw const HubRequestFailed(409, 'todo already handled');
    _move(id, TodoStatus.done);
  }
  @override
  Future<void> dismiss(int id) async {
    calls.add('dismiss:$id');
    _move(id, TodoStatus.dismissed);
  }
  @override
  Future<void> reopen(int id) async {
    calls.add('reopen:$id');
    _move(id, TodoStatus.open);
  }
}

DemoFeedRepository emptyFeed() => DemoFeedRepository(page: FeedPage.fromJson({
  'contract': 'app.v1', 'items': <Object>[], 'status': {'waiting': 0, 'running': 0},
}));

Future<void> openTodos(WidgetTester tester, FakeTodoApi api, {Brightness brightness = Brightness.light}) async {
  await pumpThread(tester, emptyFeed(), brightness: brightness, overrides: [todoApiProvider.overrideWithValue(api)]);
  await tester.tap(find.byKey(const ValueKey('header-quiet-matters')));
  await tester.pumpAndSettle();
  await tester.tap(find.byTooltip('待办'));
  await tester.pumpAndSettle();
}

void main() {
  test('meta says where it came from and how it was closed', () {
    final list = FakeTodoApi().list;
    final now = DateTime.parse('2026-11-23T10:00:00Z');
    expect(todoMeta(list.open.single, now: now), startsWith('示例同事甲（单聊） · 11 月'));
    expect(todoMeta(list.closed.first, now: now), startsWith('已办 · 你回复后自动关掉 · 示例同事甲（单聊）'));
    expect(todoMeta(list.closed.last, now: now), startsWith('已忽略 · 你点的 · 11 月'));
  });

  testWidgets('lists open and recently closed todos; the leading circle completes and reopens', (tester) async {
    final api = FakeTodoApi();
    await openTodos(tester, api);
    expect(find.text('再注册三个测试账号并发给同事甲'), findsOneWidget);
    expect(find.text('最近 14 天关掉的'), findsOneWidget);
    expect(find.textContaining('你已经在会话里回复账号已发'), findsOneWidget);
    expect(find.byIcon(Icons.check_circle_outline), findsOneWidget);
    expect(find.byIcon(Icons.remove_circle_outline), findsOneWidget);

    await tester.tap(find.byIcon(Icons.radio_button_unchecked));
    await tester.pumpAndSettle();
    expect(api.calls, ['complete:21']);
    expect(find.text('没有开着的待办。'), findsOneWidget);
    expect(find.byIcon(Icons.check_circle_outline), findsNWidgets(2));

    await tester.tap(find.byIcon(Icons.check_circle_outline).first);
    await tester.pumpAndSettle();
    expect(api.calls.last, 'reopen:21');
    expect(find.byIcon(Icons.radio_button_unchecked), findsOneWidget);
    expect(tester.takeException(), isNull);
  });

  testWidgets('swipe right completes, left ignores, closed rows swipe to reopen; undo puts it back', (tester) async {
    final api = FakeTodoApi();
    await openTodos(tester, api);
    await tester.drag(find.text('再注册三个测试账号并发给同事甲'), const Offset(-600, 0));
    await tester.pumpAndSettle();
    expect(api.calls, ['dismiss:21']);
    expect(find.text('已忽略 · 再注册三个测试账号并发给同事甲'), findsOneWidget);

    await tester.tap(find.text('撤销'));
    await tester.pumpAndSettle();
    expect(api.calls.last, 'reopen:21');
    expect(find.byIcon(Icons.radio_button_unchecked), findsOneWidget);

    await tester.drag(find.text('再注册三个测试账号并发给同事甲'), const Offset(600, 0));
    await tester.pumpAndSettle();
    expect(api.calls.last, 'complete:21');

    await tester.drag(find.text('和同事乙核对控制台上线排期'), const Offset(600, 0));
    await tester.pumpAndSettle();
    expect(api.calls.last, 'reopen:13');
    await tester.tap(find.text('撤销'));
    await tester.pumpAndSettle();
    expect(api.calls.last, 'dismiss:13', reason: '撤销重新打开时回到原来的「已忽略」');
    expect(tester.takeException(), isNull);
  });

  testWidgets('pulling down closes the sheet even when the list scrolls', (tester) async {
    final api = FakeTodoApi();
    api.list = AppTodoList(
      api.list.open,
      [for (var i = 0; i < 20; i++) AppTodo.fromJson({...api.list.closed.first.toJson(), 'id': 100 + i, 'title': '旧待办 $i'})],
      14,
    );
    await openTodos(tester, api);
    expect(find.text('最近 14 天关掉的'), findsOneWidget);
    await tester.fling(find.text('再注册三个测试账号并发给同事甲'), const Offset(0, 300), 1000);
    await tester.pumpAndSettle();
    expect(find.text('最近 14 天关掉的'), findsNothing);
  });

  testWidgets('a todo handled elsewhere shows why and refreshes', (tester) async {
    final api = FakeTodoApi()..conflict = true;
    await openTodos(tester, api);
    await tester.tap(find.byIcon(Icons.radio_button_unchecked));
    await tester.pumpAndSettle();
    expect(find.text('这条待办已经在别处处理过了'), findsOneWidget);
  });

  testWidgets('tapping an open todo whose card is not in the feed says so', (tester) async {
    await openTodos(tester, FakeTodoApi());
    await tester.tap(find.text('再注册三个测试账号并发给同事甲'));
    await tester.pumpAndSettle();
    expect(find.textContaining('卡片现在不在动态里'), findsOneWidget);
  });

  testWidgets('no hub connection hides the entry', (tester) async {
    await pumpThread(tester, emptyFeed());
    expect(find.byTooltip('待办'), findsNothing);
  });
}
