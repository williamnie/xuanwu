import 'package:flutter/material.dart';
import 'package:go_router/go_router.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:xuanwu_mobile/contract/app_contract.dart';
import 'package:xuanwu_mobile/data/feed_repository.dart';
import 'package:xuanwu_mobile/data/thread_demo_items.dart';
import 'package:xuanwu_mobile/design/theme.dart';
import 'package:xuanwu_mobile/features/thread/thread_flow.dart';
import 'package:xuanwu_mobile/state/feed_state.dart';
import 'package:xuanwu_mobile/state/thread_state.dart';

import 'fixtures/agent_session_digest_page.dart';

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

  testWidgets('会话在问你是动态最前的一行，可直接先不看；同项目跑完的会话合成一组', (tester) async {
    final page = agentSessionDigestPage();
    final newer = page.items.whereType<CardItem>().firstWhere((i) => i.card.id == 'session-newer');
    final oldest = CardItem(
      id: 'session-oldest',
      at: '2026-11-06T09:01:00Z',
      card: AppCard.fromJson({
        ...newer.card.toJson(),
        'id': 'session-oldest',
        'subject_ref': {'type': 'agent_session', 'id': 'claude:oldest'},
        'headline': '早一点的 xuanwu 会话',
        'updated_at': '2026-11-06T09:01:00Z',
      }),
    );
    final model = _model([...page.items, oldest]);
    expect(model.cards, isEmpty, reason: '会话提问不占置顶大卡');
    expect(model.waiting, 1);
    tester.view
      ..devicePixelRatio = 1
      ..physicalSize = const Size(390, 844);
    addTearDown(tester.view.reset);
    addTearDown(model.dispose);
    final open = ValueNotifier<Set<String>>({});
    addTearDown(open.dispose);
    await tester.pumpWidget(
      ProviderScope(
        child: MaterialApp.router(
          theme: buildXwTheme(Brightness.dark),
          routerConfig: GoRouter(routes: [
            GoRoute(
              path: '/',
              builder: (_, _) => Scaffold(
                body: ListenableBuilder(
                  listenable: Listenable.merge([open, model]),
                  builder: (_, _) => ThreadFlow(
                    model: model,
                    pane: ThreadPane.feed,
                    expanded: open.value,
                    onToggle: (id) => open.value = {...open.value}..toggle(id),
                  ),
                ),
              ),
            ),
            GoRoute(
              path: '/session/:id',
              builder: (_, state) => Scaffold(body: Text(state.pathParameters['id']!)),
            ),
          ]),
        ),
      ),
    );
    await tester.pumpAndSettle();
    final question = tester.getRect(find.text('检查手机推送为什么一直没响'));
    expect(question.top, lessThan(tester.getRect(find.text('xuanwu')).top));
    expect(find.text('回复'), findsOneWidget);
    expect(find.text('早一点的 xuanwu 会话'), findsNothing);
    expect(find.text('把首页卡片间距对齐设计令牌'), findsNothing);
    expect(find.text('2 个会话'), findsOneWidget);
    expect(find.text('1 个会话'), findsOneWidget);
    await tester.tap(find.text('xuanwu'));
    await tester.pumpAndSettle();
    expect(find.text('早一点的 xuanwu 会话'), findsOneWidget);
    expect(tester.getCenter(find.text('把首页卡片间距对齐设计令牌')).dy,
        lessThan(tester.getCenter(find.text('早一点的 xuanwu 会话')).dy));
    await tester.tap(find.text('早一点的 xuanwu 会话'));
    await tester.pumpAndSettle();
    expect(find.text('claude:oldest'), findsOneWidget);
    await tester.binding.handlePopRoute();
    await tester.pumpAndSettle();
    expect(find.text('把首页卡片间距对齐设计令牌'), findsOneWidget);
    await tester.tap(find.text('先不看'));
    await tester.pumpAndSettle();
    expect(find.text('检查手机推送为什么一直没响'), findsNothing);
    expect(model.waiting, 0);
    model.undoDismissals();
  });
}
