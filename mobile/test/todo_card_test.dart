import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:xuanwu_mobile/contract/app_contract.dart';
import 'package:xuanwu_mobile/data/feed_repository.dart';
import 'package:xuanwu_mobile/design/tokens.g.dart';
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
  testWidgets('待办不算等你、排在要你定后面，清单图标显示开着的数量', (tester) async {
    await pumpTodoFeed(tester, todoFeed());
    expect(find.textContaining('1 件等你'), findsOneWidget);
    expect(find.text('明早九点提醒你交周报'), findsOneWidget);
    expect(find.text('1 / 2'), findsOneWidget);
    expect(find.descendant(of: find.byTooltip('待办'), matching: find.text('3')), findsOneWidget);
    await tester.tap(find.byTooltip('下一件'));
    await tester.pumpAndSettle();
    expect(find.text('存档示例项目最新版安卓和 iOS 资料'), findsOneWidget);
    // 待办只有完成、忽略、稍后；不再问原因，也不再问「记成待办」。
    for (final label in ['完成', '忽略', '稍后']) {
      expect(find.text(label), findsOneWidget);
    }
    expect(find.text('记成待办'), findsNothing);
    expect(find.text('我已处理'), findsNothing);
  });

  testWidgets('旧 hub 的待办卡也显示「待办」且不算等你；没有数量就不显示角标', (tester) async {
    await pumpTodoFeed(tester, todoFeed(withDecision: false, oldHub: true));
    expect(find.textContaining('0 件等你'), findsOneWidget);
    expect(find.text('待办'), findsOneWidget);
    expect(find.textContaining('要你定'), findsNothing);
    expect(find.descendant(of: find.byTooltip('待办'), matching: find.byType(Text)), findsNothing);
    // 只有一件时不显示翻页。
    expect(find.byTooltip('下一件'), findsNothing);
  });

  testWidgets('卡头只有一行高，点按区仍是 44；点卡头收起，再点展开', (tester) async {
    await pumpTodoFeed(tester, todoFeed());
    expect(tester.getSize(find.byType(XwCardHead)).height, XwCardHead.height);
    expect(tester.getSize(find.byTooltip('下一件')), const Size.square(XwSize.touch));
    await tester.tapAt(tester.getTopLeft(find.byType(XwCardHead)) + const Offset(60, 18));
    await tester.pumpAndSettle();
    expect(find.byType(XwCardHead), findsNothing);
    await tester.tap(find.textContaining('1 / 2'));
    await tester.pumpAndSettle();
    expect(find.byType(XwCardHead), findsOneWidget);
  });
}
