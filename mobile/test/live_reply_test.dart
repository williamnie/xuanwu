import 'dart:async';

import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:xuanwu_mobile/app/providers.dart';
import 'package:xuanwu_mobile/contract/app_contract.dart';
import 'package:xuanwu_mobile/data/feed_repository.dart';
import 'package:xuanwu_mobile/state/feed_state.dart';

class _Feed extends DemoFeedRepository implements LiveReplyRepository {
  _Feed() : super(page: FeedPage.fromJson({
    'contract': 'app.v1',
    'items': <Object?>[],
    'status': {'waiting': 0, 'running': 0, 'state_text': ''},
  }));
  final updates = StreamController<StreamEvent>.broadcast();
  final live = StreamController<LiveReply>.broadcast();
  @override
  Stream<StreamEvent> events() => updates.stream;
  @override
  Stream<LiveReply> get liveReplies => live.stream;
}

MessageItem _reply(String text) =>
    MessageItem(id: 'turn-1:1', at: '2026-11-30T03:00:00.000Z', speaker: Speaker.xuanwu, text: text);

String _shown(ProviderContainer container) =>
    container.read(feedControllerProvider).items.whereType<MessageItem>().single.text;

void main() {
  test('reply text grows from the say stream and coarser feed updates never roll it back', () async {
    final repo = _Feed();
    final container = ProviderContainer(overrides: [feedRepositoryProvider.overrideWithValue(repo)]);
    addTearDown(container.dispose);
    container.read(feedControllerProvider);
    await pumpEventQueue();

    repo.live.add(const LiveReply('turn-1:1', '好'));
    await pumpEventQueue();
    expect(_shown(container), '好');
    repo.live.add(const LiveReply('turn-1:1', '好的，我去'));
    await pumpEventQueue();
    expect(_shown(container), '好的，我去');

    // 信息流半秒合并一次，推来的是较早的前缀：不回退已显示的字。
    repo.updates.add(FeedUpsert(_reply('好的')));
    await pumpEventQueue();
    expect(_shown(container), '好的，我去');
    expect(container.read(feedControllerProvider).items.single.at, '2026-11-30T03:00:00.000Z');

    // 流结束后以信息流的最终版本为准（哪怕与增量拼起来的不同）。
    repo.live.add(const LiveReply('turn-1:1', '好的，我去', done: true));
    repo.updates.add(FeedUpsert(_reply('好的，我去部署。')));
    await pumpEventQueue();
    expect(_shown(container), '好的，我去部署。');
    repo.updates.add(FeedUpsert(_reply('最终改写')));
    await pumpEventQueue();
    expect(_shown(container), '最终改写');
  });

  test('accepted shows a running reply at once; tools stay running until the stream ends', () async {
    final repo = _Feed();
    final container = ProviderContainer(overrides: [feedRepositoryProvider.overrideWithValue(repo)]);
    addTearDown(container.dispose);
    container.read(feedControllerProvider);
    await pumpEventQueue();

    repo.live.add(const LiveReply('turn-2:1', ''));
    await pumpEventQueue();
    var state = container.read(feedControllerProvider);
    expect(state.liveReplies, {'turn-2:1'});
    expect(state.items.whereType<MessageItem>().single.text, '');

    const running = ToolActivity(id: 'c1', name: 'issue_query', label: '1179', state: ToolState.running);
    repo.live.add(const LiveReply('turn-2:1', '', tools: [running]));
    // 信息流先推来没有工具的旧版本：不丢已显示的工具。
    repo.updates.add(FeedUpsert(MessageItem(id: 'turn-2:1', at: '2026-11-30T03:00:00.000Z', speaker: Speaker.xuanwu, text: '')));
    await pumpEventQueue();
    state = container.read(feedControllerProvider);
    expect(state.items.whereType<MessageItem>().single.tools, [running]);

    repo.live.add(const LiveReply('turn-2:1', '好了', done: true, tools: [running]));
    await pumpEventQueue();
    expect(container.read(feedControllerProvider).liveReplies, isEmpty);
  });

  test('锁屏时答完了，回来不再显示正在回复', () async {
    final repo = _Feed();
    final container = ProviderContainer(overrides: [feedRepositoryProvider.overrideWithValue(repo)]);
    addTearDown(container.dispose);
    container.read(feedControllerProvider);
    await pumpEventQueue();
    repo.live.add(const LiveReply('turn-3:1', ''));
    await pumpEventQueue();
    container.read(appForegroundProvider.notifier).set(false);
    await pumpEventQueue();
    repo.live.add(const LiveReply('turn-3:1', '好了', done: true));
    await pumpEventQueue();
    container.read(appForegroundProvider.notifier).set(true);
    await pumpEventQueue();
    expect(container.read(feedControllerProvider).liveReplies, isEmpty);
  });

  test('pending live reply stays after its user message even when phone clock lags server clock', () async {
    final repo = _Feed();
    final container = ProviderContainer(overrides: [feedRepositoryProvider.overrideWithValue(repo)]);
    addTearDown(container.dispose);
    container.read(feedControllerProvider);
    await pumpEventQueue();

    // 旧版 hub 未带 accepted.at，且手机本地时间落后服务端（服务端时间设为遥远未来模拟时钟偏慢）。
    repo.live.add(const LiveReply('turn-3:1', ''));
    await pumpEventQueue();
    repo.updates.add(FeedUpsert(MessageItem(
      id: 'turn-3:0',
      at: '2099-01-01T00:00:05.000Z',
      speaker: Speaker.user,
      text: '把鱼缸灯打开。',
    )));
    await pumpEventQueue();

    final items = container.read(feedControllerProvider).items.whereType<MessageItem>().toList();
    expect(items.map((m) => m.id).toList(), ['turn-3:0', 'turn-3:1']);
    expect(items[1].atTime.isBefore(items[0].atTime), isFalse);
  });

  test('accepted server timestamp keeps live reply ordered after same-millisecond user message', () async {
    final repo = _Feed();
    final container = ProviderContainer(overrides: [feedRepositoryProvider.overrideWithValue(repo)]);
    addTearDown(container.dispose);
    container.read(feedControllerProvider);
    await pumpEventQueue();

    const ts = '2099-01-01T00:01:00.000Z';
    repo.live.add(const LiveReply('turn-4:1', '', at: ts));
    await pumpEventQueue();
    repo.updates.add(FeedUpsert(MessageItem(
      id: 'turn-4:0',
      at: ts,
      speaker: Speaker.user,
      text: '把鱼缸灯打开。',
    )));
    await pumpEventQueue();

    final items = container.read(feedControllerProvider).items.whereType<MessageItem>().toList();
    expect(items.map((m) => m.id).toList(), ['turn-4:0', 'turn-4:1']);
  });
}
