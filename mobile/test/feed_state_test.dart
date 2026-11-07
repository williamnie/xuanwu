import 'dart:convert';
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:xuanwu_mobile/contract/app_contract.dart';
import 'package:xuanwu_mobile/design/widgets.dart';
import 'package:xuanwu_mobile/state/feed_state.dart';

FeedPage page() => FeedPage.fromJson(jsonDecode(File('contract/fixtures/feed_page.json').readAsStringSync()) as Map<String, Object?>);

List<StreamEvent> events() => (jsonDecode(File('contract/fixtures/stream_events.json').readAsStringSync()) as List<Object?>)
    .map((e) => StreamEvent.fromJson(e! as Map<String, Object?>))
    .toList();

void main() {
  FeedState initial() => FeedState(items: page().items, status: page().status, loading: false);

  test('filters: 等你 shows cards that need you, 在跑 shows running cards', () {
    final state = initial();
    expect(state.copyWith(filter: FeedFilter.all).visible, hasLength(3));
    expect(state.copyWith(filter: FeedFilter.waiting).visible.map((i) => i.id), ['f-002']);
    expect(state.copyWith(filter: FeedFilter.running).visible.map((i) => i.id), ['f-003']);
  });

  test('stream events update cards in place, remove items and refresh status', () {
    var state = initial();
    for (final event in events()) {
      state = applyStreamEvent(state, event);
    }
    final cards = state.items.whereType<CardItem>().map((i) => i.card).toList();
    // card-work-77 从「在跑」长成「交付」：同一张卡只剩一项（ADR 2.2）。
    expect(cards.where((c) => c.id == 'card-work-77').map((c) => c.kind), [CardKind.delivered]);
    // 已处理的回复卡被移除，卡住的卡出现。
    expect(cards.any((c) => c.id == 'card-inbox-1201'), isFalse);
    expect(cards.any((c) => c.id == 'card-work-78' && c.tone == CardTone.problem), isTrue);
    expect(state.status.waiting, 1);
    // 仍按时间排序。
    final times = state.items.map((i) => i.atTime).toList();
    expect(times, orderedEquals([...times]..sort()));
  });
}
