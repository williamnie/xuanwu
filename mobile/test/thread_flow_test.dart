import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:xuanwu_mobile/contract/app_contract.dart';
import 'package:xuanwu_mobile/data/feed_repository.dart';
import 'package:xuanwu_mobile/data/thread_demo_items.dart';
import 'package:xuanwu_mobile/design/theme.dart';
import 'package:xuanwu_mobile/features/thread/thread_flow.dart';
import 'package:xuanwu_mobile/state/feed_state.dart';
import 'package:xuanwu_mobile/state/thread_state.dart';

Future<void> _show(
  WidgetTester tester,
  ThreadController model,
  ThreadPane pane, {
  ValueNotifier<Set<String>>? expanded,
}) async {
  final open = expanded ?? ValueNotifier<Set<String>>({});
  tester.view
    ..devicePixelRatio = 1
    ..physicalSize = const Size(320, 260);
  addTearDown(tester.view.reset);
  addTearDown(model.dispose);
  addTearDown(open.dispose);
  await tester.pumpWidget(
    ProviderScope(
      child: MaterialApp(
        theme: buildXwTheme(Brightness.dark),
        home: Scaffold(
          body: ValueListenableBuilder<Set<String>>(
            valueListenable: open,
            builder: (_, ids, _) => ThreadFlow(
              model: model,
              pane: pane,
              expanded: ids,
              onToggle: (id) => open.value = {...ids}..toggle(id),
            ),
          ),
        ),
      ),
    ),
  );
  await tester.pumpAndSettle();
}

extension on Set<String> {
  void toggle(String id) {
    if (!remove(id)) add(id);
  }
}

ThreadController _model(List<FeedItem> items) => ThreadController(
  DemoFeedRepository(),
  FeedController(),
  FeedState(items: items, loading: false),
);

(CardItem, List<MessageItem>) _runAndTalk() {
  final run = threadDemoItems(DateTime(2026, 11, 9, 14, 24)).whereType<CardItem>().firstWhere(
    (i) => i.card.kind == CardKind.running,
  );
  return (run, [
    for (var i = 1; i <= 150; i++)
      MessageItem(
        id: 'message-$i',
        speaker: Speaker.user,
        text: '发言 $i',
        at: run.atTime.add(Duration(seconds: i)).toIso8601String(),
      ),
  ]);
}

void main() {
  testWidgets('动态只放卡片，在跑的在最前，可展开看最近几步', (tester) async {
    final (run, talk) = _runAndTalk();
    final model = _model([run, ...talk]);
    await _show(tester, model, ThreadPane.feed);
    expect(find.textContaining('发言'), findsNothing);
    expect(find.text(run.card.headline).hitTestable(), findsOneWidget);
    await tester.tap(find.text(run.card.headline));
    await tester.pumpAndSettle();
    expect(find.text(run.card.progress!.steps!.last.text).hitTestable(), findsOneWidget);
  });

  testWidgets('对话只放说的话，最新在底部', (tester) async {
    final (run, talk) = _runAndTalk();
    final model = _model([run, ...talk]);
    await _show(tester, model, ThreadPane.chat);
    expect(find.text('发言 150').hitTestable(), findsOneWidget);
    expect(find.text(run.card.headline), findsNothing);
  });

  testWidgets('回执在动态里保留原文和可展开的问答', (tester) async {
    final model = _model([])
      ..receipts.add(
        ThreadReceipt('已回复小周', '请贴订单号', [
          const ThreadAnswer('为什么现在？', '值班群还在等你。'),
        ]),
      );
    await _show(tester, model, ThreadPane.feed);
    expect(find.text('“请贴订单号”'), findsOneWidget);
    expect(find.textContaining('值班群还在等你'), findsNothing);
    await tester.tap(find.textContaining('当时的 1 轮问答'));
    await tester.pumpAndSettle();
    expect(find.text('你：为什么现在？'), findsOneWidget);
    expect(find.text('玄武：值班群还在等你。'), findsOneWidget);
  });

  testWidgets('未发送的原话在对话里有排队标注', (tester) async {
    final model = _model([])..queued.add(QueuedSpeech('记下这件事', InputTarget.global, null));
    await _show(tester, model, ThreadPane.chat);
    expect(find.text('等待连接 · 对玄武说'), findsOneWidget);
  });
}
