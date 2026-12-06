import 'dart:convert';
import 'dart:io';

import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:xuanwu_mobile/app/providers.dart';
import 'package:xuanwu_mobile/contract/agent_session_contract.dart';
import 'package:xuanwu_mobile/contract/app_contract.dart';
import 'package:xuanwu_mobile/state/foreground_notice.dart';

Json _fixture(String name) =>
    jsonDecode(File('contract/fixtures/$name.json').readAsStringSync()) as Json;

void main() {
  test('会话历史静默，新回复即时提醒，晚到的同轮动态不再次点亮', () {
    var sounds = 0;
    final container = ProviderContainer(
      overrides: [
        foregroundSoundProvider.overrideWithValue(() async {
          sounds++;
        }),
      ],
    );
    addTearDown(container.dispose);
    final notices = container.read(foregroundNoticesProvider.notifier);
    final json = _fixture('agent_session');
    final session = AgentSession.fromJson(json);
    final previous = AgentSession.fromJson({
      ...json,
      'turns': [(json['turns'] as List).first],
    });
    notices.sessionUpdated(null, previous);
    expect(container.read(foregroundNoticesProvider), isNull);
    notices.sessionUpdated(previous, session);
    expect(container.read(foregroundNoticesProvider)?.title, session.title);
    notices.clear();
    final card = AppCard.fromJson(_fixture('agent_session_card'));
    notices.fromFeed(CardItem(id: card.id, at: card.updatedAt, card: card), null);
    expect(container.read(foregroundNoticesProvider), isNull);
    expect(sounds, 1);
  });

  test('后台不响；前台 FCM 先到时 SSE 只补标题；下一轮仍能提醒', () {
    var sounds = 0;
    final container = ProviderContainer(
      overrides: [
        foregroundSoundProvider.overrideWithValue(() async {
          sounds++;
        }),
      ],
    );
    addTearDown(container.dispose);
    final notices = container.read(foregroundNoticesProvider.notifier);
    // 普通已完成的 code agent 会话不再弹前台横幅和提示音。
    final doneCard = AppCard.fromJson(_fixture('agent_session_card'));
    container.read(appForegroundProvider.notifier).set(true);
    notices.fromFeed(CardItem(id: doneCard.id, at: doneCard.updatedAt, card: doneCard), null);
    expect(container.read(foregroundNoticesProvider), isNull);
    expect(sounds, 0);

    // 「在问你（decide）」会话仍按原规则提醒。
    final card = AppCard.fromJson(_fixture('agent_session_question_card'));
    final item = CardItem(id: card.id, at: card.updatedAt, card: card);
    container.read(appForegroundProvider.notifier).set(false);
    notices.fromFeed(item, null);
    expect(sounds, 0);
    container.read(appForegroundProvider.notifier).set(true);
    notices.fromPush(card.id);
    expect(sounds, 1);
    notices.fromFeed(item, null);
    expect(container.read(foregroundNoticesProvider)?.title, card.headline);
    notices.clear();
    notices.fromFeed(item, null);
    expect(container.read(foregroundNoticesProvider), isNull);
    final next = AppCard.fromJson({...card.toJson(), 'updated_at': '2026-11-07T12:00:00Z'});
    notices.fromFeed(CardItem(id: next.id, at: next.updatedAt, card: next), item);
    expect(container.read(foregroundNoticesProvider)?.id, card.id);
    expect(sounds, 1, reason: '短时间连续到达只响一次');
  });
}
