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
}
