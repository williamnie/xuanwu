import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:xuanwu_mobile/contract/app_contract.dart';
import 'package:xuanwu_mobile/data/feed_repository.dart';
import 'package:xuanwu_mobile/design/widgets.dart';
import 'package:xuanwu_mobile/state/todo_state.dart';

import 'fixtures/thread_screen_harness.dart';
import 'todo_sheet_test.dart' show FakeTodoApi;

Json _card(String id, String label, String headline, {String? intent, required String at, required String primary}) => {
  'type': 'card', 'id': id, 'at': at,
  'card': {
    'schema': 'app.card.v1', 'id': id, 'kind': 'decide', 'tone': 'wait', 'label': label, 'intent': ?intent,
    'subject_ref': {'type': 'action_proposal', 'id': id}, 'headline': headline, 'source': '示例同事甲 · 钉钉', 'risk': 'low',
    'primary': {'label': primary, 'decision': 'approve'},
    'secondary': [{'label': '不用', 'decision': 'reject'}, {'label': '稍后', 'decision': 'snooze'}],
    'updated_at': at,
  },
};

/// 一条待办（最新）加可选的一件要你定。旧 hub 的标签仍是「要你定 · 待办」，也没有 intent。
DemoFeedRepository todoFeed({bool withDecision = true, bool oldHub = false}) => DemoFeedRepository(
  clock: () => DateTime.utc(2026, 12, 2, 19),
  page: FeedPage.fromJson({
    'contract': 'app.v1',
    'status': {'waiting': withDecision ? 1 : 0, 'running': 0, if (!oldHub) 'todos': 3},
    'items': [
      if (withDecision) _card('proposal-1', '要你定 · 提醒', '明早九点提醒你交周报', intent: 'reminder', at: '2026-12-02T18:00:00.000Z', primary: '同意'),
      _card('todo:7', oldHub ? '要你定 · 待办' : '待办', '存档示例项目最新版安卓和 iOS 资料', intent: oldHub ? null : 'todo', at: '2026-12-02T18:30:00.000Z', primary: '完成'),
    ],
  }),
);

Future<void> pumpTodoFeed(WidgetTester tester, DemoFeedRepository repo, {Brightness brightness = Brightness.light}) =>
    pumpThread(tester, repo, brightness: brightness, overrides: [todoApiProvider.overrideWithValue(FakeTodoApi())]);

void main() {
  testWidgets('待办不算等你，单流直接展示完成/忽略/稍后', (tester) async {
    await pumpTodoFeed(tester, todoFeed());
    expect(find.text('待定 1'), findsOneWidget);
    expect(find.text('存档示例项目最新版安卓和 iOS 资料'), findsOneWidget);
    final todoCard = find.byKey(const ValueKey('stream-decide-todo:7'));
    expect(todoCard, findsOneWidget);
    for (final label in ['完成', '忽略', '稍后']) {
      expect(find.descendant(of: todoCard, matching: find.text(label)), findsOneWidget);
    }
    expect(find.descendant(of: todoCard, matching: find.text('记成待办')), findsNothing);
    expect(find.descendant(of: todoCard, matching: find.text('我已处理')), findsNothing);
  });

  testWidgets('旧 hub 的待办卡也显示「待办」且不算等你，0 待定退回极淡清单图标', (tester) async {
    await pumpTodoFeed(tester, todoFeed(withDecision: false, oldHub: true));
    expect(find.byKey(const ValueKey('header-quiet-matters')), findsOneWidget);
    expect(find.text('待办'), findsOneWidget);
    expect(find.textContaining('要你定'), findsNothing);
  });

  testWidgets('单流卡片卡头高度遵循 XwCardHead.height', (tester) async {
    await pumpTodoFeed(tester, todoFeed());
    expect(tester.getSize(find.byType(XwCardHead).first).height, XwCardHead.height);
  });
}
