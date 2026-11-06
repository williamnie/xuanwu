import 'dart:async';

import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../app/providers.dart';
import '../contract/app_contract.dart';
import '../data/feed_repository.dart';
import '../design/widgets.dart' show FeedFilter;

/// 对话流状态：按时间从早到晚排列；同一 id 只有一项（卡片原地更新，ADR 2.2）。
class FeedState {
  const FeedState({
    this.items = const [],
    this.status = AppStatus.empty,
    this.filter = FeedFilter.all,
    this.loading = true,
    this.error,
  });

  final List<FeedItem> items;
  final AppStatus status;
  final FeedFilter filter;
  final bool loading;
  final Object? error;

  /// 当前筛选下显示的项（ADR 2.1：等你 = 要你定的卡；在跑 = 在跑卡）。
  List<FeedItem> get visible => switch (filter) {
        FeedFilter.all => items,
        FeedFilter.waiting => [for (final i in items) if (i is CardItem && i.card.needsYou) i],
        FeedFilter.running => [for (final i in items) if (i is CardItem && i.card.kind == CardKind.running) i],
      };

  FeedState copyWith({List<FeedItem>? items, AppStatus? status, FeedFilter? filter, bool? loading, Object? error}) => FeedState(
        items: items ?? this.items,
        status: status ?? this.status,
        filter: filter ?? this.filter,
        loading: loading ?? this.loading,
        error: error,
      );
}

/// 把一条实时事件合进状态。纯函数，单独测试。
FeedState applyStreamEvent(FeedState state, StreamEvent event) {
  switch (event) {
    case FeedUpsert(:final item):
      final items = [for (final i in state.items) if (i.id != item.id) i];
      // 卡片 id 稳定：同一张卡换了 feed item id 也只保留最新一项。
      if (item is CardItem) items.removeWhere((i) => i is CardItem && i.card.id == item.card.id);
      items.add(item);
      items.sort((a, b) => a.atTime.compareTo(b.atTime));
      return state.copyWith(items: items, error: state.error);
    case FeedRemove(:final id):
      return state.copyWith(items: [for (final i in state.items) if (i.id != id) i], error: state.error);
    case StatusUpdate(:final status):
      return state.copyWith(status: status, error: state.error);
  }
}

class FeedController extends Notifier<FeedState> {
  StreamSubscription<StreamEvent>? _subscription;

  FeedRepository get _repo => ref.read(feedRepositoryProvider);

  @override
  FeedState build() {
    ref.onDispose(() => _subscription?.cancel());
    unawaited(_start());
    return const FeedState();
  }

  Future<void> _start() async {
    try {
      final page = await _repo.load();
      final items = [...page.items]..sort((a, b) => a.atTime.compareTo(b.atTime));
      state = state.copyWith(items: items, status: page.status, loading: false);
      _subscription = _repo.events().listen(
        (event) => state = applyStreamEvent(state, event),
        onError: (Object error) => state = state.copyWith(error: error),
      );
    } on Object catch (error) {
      state = state.copyWith(loading: false, error: error);
    }
  }

  void setFilter(FeedFilter filter) => state = state.copyWith(filter: filter, error: state.error);

  Future<void> decide(AppCard card, Decision decision, {String? instruction, String? reason, String? choiceId}) => _repo.decide(
        card,
        CardDecisionRequest(
          decision: decision,
          expectedUpdatedAt: card.updatedAt,
          instruction: instruction,
          reason: reason,
          choiceId: choiceId,
        ),
      );

  Future<void> say(String text) => _repo.say(text);
}

final feedControllerProvider = NotifierProvider<FeedController, FeedState>(FeedController.new);
