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
  ValueNotifier<String?> selected,
) async {
  tester.view
    ..devicePixelRatio = 1
    ..physicalSize = const Size(320, 260);
  addTearDown(tester.view.reset);
  addTearDown(model.dispose);
  addTearDown(selected.dispose);
  await tester.pumpWidget(
    ProviderScope(
      child: MaterialApp(
        theme: buildXwTheme(Brightness.dark),
        home: Scaffold(
          body: ValueListenableBuilder<String?>(
            valueListenable: selected,
            builder: (_, id, _) => ThreadFlow(
              model: model,
              expandedRun: id,
              onExpandRun: (value) => selected.value = value,
            ),
          ),
        ),
      ),
    ),
  );
  await tester.pumpAndSettle();
}

ThreadController _model(List<FeedItem> items) => ThreadController(
  DemoFeedRepository(),
  FeedController(),
  FeedState(items: items, loading: false),
);

void main() {
  testWidgets('选择屏外运行卡能直接看到最近几步，然后仍可上下滚动', (tester) async {
    final run = threadDemoItems(DateTime(2026, 11, 9, 14, 24)).whereType<CardItem>().firstWhere(
      (i) => i.card.kind == CardKind.running,
    );
    final model = _model([
      run,
      for (var i = 1; i <= 150; i++)
        MessageItem(
          id: 'message-$i',
          speaker: Speaker.user,
          text: '发言 $i',
          at: run.atTime.add(Duration(seconds: i)).toIso8601String(),
        ),
    ]);
    final selected = ValueNotifier<String?>(null);
    await _show(tester, model, selected);
    expect(find.text('发言 150').hitTestable(), findsOneWidget);
    expect(find.text(run.card.headline), findsNothing);
    selected.value = run.card.id;
    await tester.pumpAndSettle();
    expect(find.text(run.card.headline).hitTestable(), findsOneWidget);
    expect(
      find.text(run.card.progress!.steps!.last.text).hitTestable(),
      findsOneWidget,
    );
    selected.value = null;
    await tester.pumpAndSettle();
    expect(find.text('发言 150').hitTestable(), findsOneWidget);
  });

  testWidgets('回执保留原文和可展开的问答，未发送的原话有排队标注', (tester) async {
    final model = _model([])
      ..receipts.add(
        ThreadReceipt('已回复小周', '请贴订单号', [
          const ThreadAnswer('为什么现在？', '值班群还在等你。'),
        ]),
      )
      ..queued.add(QueuedSpeech('记下这件事', InputTarget.global, null));
    await _show(tester, model, ValueNotifier<String?>(null));
    expect(find.text('“请贴订单号”'), findsOneWidget);
    expect(find.text('等待连接 · 对玄武说'), findsOneWidget);
    expect(find.textContaining('值班群还在等你'), findsNothing);
    await tester.tap(find.textContaining('当时的 1 轮问答'));
    await tester.pumpAndSettle();
    expect(find.text('你：为什么现在？'), findsOneWidget);
    expect(find.text('玄武：值班群还在等你。'), findsOneWidget);
  });
}
