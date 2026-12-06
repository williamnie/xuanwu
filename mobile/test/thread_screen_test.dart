import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:xuanwu_mobile/contract/app_contract.dart';
import 'package:xuanwu_mobile/data/thread_demo_repository.dart';

import 'fixtures/thread_screen_harness.dart';

class _RecordingRepo extends ThreadDemoRepository {
  _RecordingRepo() : super(decisionDelay: Duration.zero);

  final calls = <(String, Decision)>[];
  final messages = <String>[];
  final reasons = <String?>[];
  int inspections = 0;
  Object? failNextSay;

  @override
  Future<void> decide(AppCard card, CardDecisionRequest request) {
    calls.add((card.id, request.decision));
    reasons.add(request.reason);
    return super.decide(card, request);
  }

  @override
  Future<void> say(String text, {AppCard? card}) {
    final error = failNextSay;
    if (error != null) {
      failNextSay = null;
      return Future<void>.error(error);
    }
    messages.add(text);
    return super.say(text, card: card);
  }

  @override
  Future<FeedPage> inspect() {
    inspections++;
    return super.inspect();
  }
}

const _send = '发到 支付值班群';
const _original = '能贴一条报错的订单号和报错时间吗？';
const _shortened = '能贴一条报错的订单号吗？';

Finder _card(String id) => find.byKey(ValueKey('stream-decide-$id'));

Future<void> _tapInCard(WidgetTester tester, String cardId, String label) async {
  final cardFinder = _card(cardId);
  if (cardFinder.evaluate().isEmpty) {
    await tester.scrollUntilVisible(cardFinder, 240, scrollable: find.byType(Scrollable).first);
  }
  final target = find.descendant(of: cardFinder, matching: find.text(label));
  await tester.scrollUntilVisible(target, 160, scrollable: find.byType(Scrollable).first);
  await Scrollable.ensureVisible(tester.element(target), alignment: 0.5);
  await tester.pumpAndSettle();
  await tester.tap(target);
}

void main() {
  testWidgets('可改稿卡上的问玄武带上引用直接对话，普通问句也不会触发改稿', (tester) async {
    final repo = _RecordingRepo();
    await pumpThread(tester, repo);
    await _tapInCard(tester, 'zhou', '问玄武');
    await tester.pumpAndSettle();
    const question = '这句话是小周说的吗？';
    await speakToXuanwu(tester, question);
    expect(repo.messages, [question]);
    expect(repo.calls, isEmpty);
    expect(find.text('记下了。').hitTestable(), findsOneWidget);
    expect(find.byType(TextField).hitTestable(), findsOneWidget);
    // 对话记录里这句发言标着说的是哪件事，去掉输入框的引用后仍在。
    expect(find.textContaining('↳ 说的是'), findsNWidgets(2));
    await tester.tap(find.byTooltip('去掉引用'));
    await tester.pumpAndSettle();
    expect(find.textContaining('↳ 说的是'), findsOneWidget);
  });

  for (final entry in const {'我已处理': 'handled', '不用回 · 闲聊或分错了': 'ignore', '记成待办': 'todo'}.entries) {
    testWidgets('无需菜单即可用 ${entry.value} 处理回复', (tester) async {
      final repo = _RecordingRepo();
      await pumpThread(tester, repo);
      await tester.pump(const Duration(seconds: 1));
      expect(find.byType(PopupMenuButton<String>), findsNothing);
      expect(find.byType(ListTile), findsNothing);
      await _tapInCard(tester, 'zhou', entry.key);
      await tester.pump();
      expect(repo.calls, [('zhou', Decision.reject)]);
      expect(repo.reasons, [entry.value]);
      await tester.pump(const Duration(milliseconds: 300));
      await tester.pump(const Duration(milliseconds: 120));
      await tester.pump(const Duration(seconds: 1));
    });
  }

  testWidgets('点草稿原文使用底部面板，取消不修改草稿', (tester) async {
    final repo = _RecordingRepo();
    await pumpThread(tester, repo);
    await tester.ensureVisible(find.text(_original));
    await tester.tap(find.text(_original));
    await tester.pumpAndSettle();
    expect(find.byType(BottomSheet), findsOneWidget);
    expect(find.byType(AlertDialog), findsNothing);
    expect(find.byType(PopupMenuButton<String>), findsNothing);
    await tester.tap(find.text('取消'));
    await tester.pumpAndSettle();
    expect(repo.calls, isEmpty);
    expect(find.text(_original), findsOneWidget);
    await tester.pump(const Duration(seconds: 1));
  });

  testWidgets('改稿与撤销都不对外发送', (tester) async {
    final repo = _RecordingRepo();
    await pumpThread(tester, repo);
    await shortenDraft(tester);
    expect(find.text(_shortened), findsOneWidget);
    final undo = find.descendant(of: _card('zhou'), matching: find.text('撤销'));
    expect(undo, findsOneWidget);
    await tester.ensureVisible(undo);
    await tester.tap(undo);
    await tester.pumpAndSettle();
    final card = (await repo.load()).items.whereType<CardItem>().firstWhere((i) => i.card.id == 'zhou').card;
    expect(card.body, _original);
    expect(repo.calls, [('zhou', Decision.requestChanges), ('zhou', Decision.requestChanges)]);
    expect(repo.messages, isEmpty);
  });

  testWidgets('回复小周、审查 MR、授权，只有显式点主动作才会发出', (tester) async {
    final repo = _RecordingRepo();
    await pumpThread(tester, repo);
    await tester.pump(const Duration(seconds: 1));
    await _tapInCard(tester, 'zhou', _send);
    await tester.pumpAndSettle();
    await tester.pump(const Duration(seconds: 1));
    await _tapInCard(tester, 'mr', '为什么提醒你');
    await tester.pumpAndSettle();
    expect(find.textContaining('合并后再提'), findsWidgets);
    await tester.pump(const Duration(seconds: 1));
    await _tapInCard(tester, 'mr', '评论到 MR !219');
    await tester.pumpAndSettle();
    await tester.pump(const Duration(seconds: 1));
    await _tapInCard(tester, 'perm', '仅本次允许');
    await tester.pumpAndSettle();
    await tester.pump(const Duration(milliseconds: 200));
    expect(find.byTooltip('去掉引用'), findsNothing);
    expect(repo.calls, [('zhou', Decision.approve), ('mr', Decision.approve), ('perm', Decision.approve)]);
    expect(find.textContaining('已回复小周'), findsWidgets);
  });

  testWidgets('渠道拒绝保留已改草稿，不产生回执，允许重试', (tester) async {
    final repo = _RecordingRepo();
    await pumpThread(tester, repo);
    await shortenDraft(tester);
    repo.inject(ThreadDemoFault.sendFailed);
    await tester.pump(const Duration(seconds: 1));
    await _tapInCard(tester, 'zhou', _send);
    await tester.pumpAndSettle();
    expect(find.textContaining('没发出去'), findsOneWidget);
    expect(find.text(_shortened), findsOneWidget);
    expect(find.textContaining('已回复小周'), findsNothing);
    final retry = find.descendant(of: _card('zhou'), matching: find.textContaining('重试 ·'));
    await tester.ensureVisible(retry);
    await tester.tap(retry);
    await tester.pumpAndSettle();
    await tester.drag(find.byType(Scrollable).first, const Offset(0, -600));
    await tester.pumpAndSettle();
    expect(find.textContaining('已回复小周'), findsWidgets);
  });

  testWidgets('重试拒绝权限请求时保留拒绝决定', (tester) async {
    final repo = _RecordingRepo();
    await pumpThread(tester, repo);
    await tester.pump(const Duration(seconds: 1));
    repo.inject(ThreadDemoFault.sendFailed);
    await _tapInCard(tester, 'perm', '拒绝');
    await tester.pumpAndSettle();
    final retry = find.descendant(of: _card('perm'), matching: find.textContaining('重试 ·'));
    await Scrollable.ensureVisible(tester.element(retry), alignment: 0.5);
    await tester.pumpAndSettle();
    await tester.pump(const Duration(seconds: 1));
    await tester.tap(retry);
    await tester.pumpAndSettle();
    await tester.pump(const Duration(milliseconds: 200));
    expect(repo.calls, [('perm', Decision.reject), ('perm', Decision.reject)]);
  });

  testWidgets('未知送达只允许查快照，不重发也不生成成功回执', (tester) async {
    final repo = _RecordingRepo()..inject(ThreadDemoFault.deliveryUnknown);
    await pumpThread(tester, repo);
    await tester.pump(const Duration(seconds: 1));
    await _tapInCard(tester, 'zhou', _send);
    await tester.pumpAndSettle();
    expect(find.textContaining('送达待确认'), findsWidgets);
    expect(find.textContaining('重试 ·'), findsNothing);
    expect(find.textContaining('已回复小周'), findsNothing);
    final reads = repo.inspections;
    await _tapInCard(tester, 'zhou', '查一下');
    await tester.pumpAndSettle();
    expect(repo.inspections, reads + 1);
    expect(repo.calls, [('zhou', Decision.approve)]);
    expect(find.textContaining('送达仍待核实'), findsWidgets);
    expect(find.textContaining('重试 ·'), findsNothing);
  });

  testWidgets('断线禁用对外动作；单流底部的发言在重连时交给玄武', (tester) async {
    final repo = _RecordingRepo();
    await pumpThread(tester, repo);
    await tester.pump(const Duration(seconds: 1));
    repo.setOnline(false);
    await tester.pumpAndSettle();
    expect(find.textContaining('连不上电脑'), findsWidgets);
    await _tapInCard(tester, 'zhou', _send);
    await tester.pump();
    expect(repo.calls, isEmpty);
    expect(find.byTooltip('去掉引用'), findsNothing);
    const speech = '记得帮我看回归结果';
    await speakToXuanwu(tester, speech);
    expect(repo.messages, isEmpty);
    repo.setOnline(true);
    await tester.pumpAndSettle();
    expect(repo.messages, [speech]);
    expect(find.text(speech), findsOneWidget);
    expect(repo.calls, isEmpty);
  });

  testWidgets('小屏点改一下，键盘弹出后仍看得到改的是哪件和输入框', (tester) async {
    final repo = _RecordingRepo();
    await pumpThread(tester, repo, size: const Size(320, 640));
    await _tapInCard(tester, 'zhou', '改一下');
    tester.view.viewInsets = const FakeViewPadding(bottom: 240);
    await tester.pumpAndSettle();
    final reference = tester.getRect(find.textContaining('正在改：').hitTestable());
    final composer = tester.getRect(find.byType(TextField).hitTestable());
    expect(reference.top, greaterThan(0));
    expect(reference.bottom, lessThanOrEqualTo(composer.top));
    expect(composer.bottom, lessThanOrEqualTo(400));
  });

  testWidgets('0-Tab 单信息流首页同屏展示活卡片与输入框，改稿原地更新', (tester) async {
    final repo = _RecordingRepo();
    await pumpThread(tester, repo);
    expect(find.byType(TextField).hitTestable(), findsOneWidget);
    await shortenDraft(tester);
    expect(find.byType(TextField).hitTestable(), findsOneWidget);
    expect(find.text(_shortened), findsOneWidget);
  });

  testWidgets('改稿出错保留原文；为什么提醒你原地列出依据、不代玄武作答', (tester) async {
    final repo = _RecordingRepo()..inject(ThreadDemoFault.reviseFailed);
    await pumpThread(tester, repo);
    await shortenDraft(tester);
    expect(find.textContaining('可以直接点原文编辑'), findsOneWidget);
    expect(find.text(_original), findsOneWidget);
    expect(find.text(_shortened), findsNothing);
    await _tapInCard(tester, 'zhou', '为什么提醒你');
    await tester.pumpAndSettle();
    expect(find.descendant(of: _card('zhou'), matching: find.text('为什么提醒你')), findsNothing);
    expect(find.textContaining('不替你下结论'), findsWidgets);
    expect(find.textContaining('玄武：'), findsNothing);
    expect(repo.messages, isEmpty);
    expect(repo.calls, [('zhou', Decision.requestChanges)]);
  });

  testWidgets('发言未获确认时以浮动轻提示弹出并保留输入框草稿', (tester) async {
    final repo = _RecordingRepo()..failNextSay = Exception('timeout');
    await pumpThread(tester, repo);
    const speech = '这个应该追加到#1163中';
    await speakToXuanwu(tester, speech);
    await tester.pump();
    final snack = tester.widget<SnackBar>(find.byType(SnackBar));
    expect(snack.behavior, SnackBarBehavior.floating);
    expect(find.text('发言未获确认，请先查看对话。'), findsOneWidget);
    final field = tester.widget<TextField>(find.byType(TextField));
    expect(field.controller?.text, speech);
  });
}
