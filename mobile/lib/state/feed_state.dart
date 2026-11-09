import 'dart:async';

import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../app/providers.dart';
import '../contract/app_contract.dart';
import '../data/feed_repository.dart';
import '../data/hub_client.dart';
import '../design/widgets.dart' show FeedFilter;

/// 对话流状态：按时间从早到晚排列；同一 id 只有一项（卡片原地更新，ADR 2.2）。
class FeedState {
  const FeedState({
    this.items = const [],
    this.status = AppStatus.empty,
    this.filter = FeedFilter.all,
    this.loading = true,
    this.error,
    this.readingBriefs = const {},
  });

  final List<FeedItem> items;
  final AppStatus status;
  final FeedFilter filter;
  final bool loading;
  final Object? error;
  final Set<int> readingBriefs;

  /// 当前筛选下显示的项（ADR 2.1：等你 = 要你定的卡；在跑 = 在跑卡）。
  List<FeedItem> get visible => switch (filter) {
        FeedFilter.all => items,
        FeedFilter.waiting => [for (final i in items) if (i is CardItem && i.card.needsYou) i],
        FeedFilter.running => [for (final i in items) if (i is CardItem && i.card.kind == CardKind.running) i],
      };

  FeedState copyWith({List<FeedItem>? items, AppStatus? status, FeedFilter? filter, bool? loading, Object? error, Set<int>? readingBriefs}) => FeedState(
        items: items ?? this.items,
        status: status ?? this.status,
        filter: filter ?? this.filter,
        loading: loading ?? this.loading,
        error: error,
        readingBriefs: readingBriefs ?? this.readingBriefs,
      );
}

// Keep one brief even across a reconnect or a batch of SSE changes. Reading the
// latest must not expose older unread history; historical briefs belong on Web.
List<FeedItem> _latestBriefOnly(List<FeedItem> items) {
  BriefItem? latest;
  for (final item in items.whereType<BriefItem>()) {
    if (latest == null || item.atTime.isAfter(latest.atTime) ||
        (item.atTime.isAtSameMomentAs(latest.atTime) && item.briefId > latest.briefId)) { latest = item; }
  }
  return [for (final item in items) if (item is! BriefItem || (identical(item, latest) && item.readAt.isEmpty)) item];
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
      return state.copyWith(items: _latestBriefOnly(items), error: state.error);
    case FeedRemove(:final id):
      return state.copyWith(items: [for (final i in state.items) if (i.id != id) i], error: state.error);
    case StatusUpdate(:final status):
      return state.copyWith(status: status, error: state.error);
  }
}

class FeedController extends Notifier<FeedState> {
  StreamSubscription<StreamEvent>? _subscription;
  int _generation = 0;

  FeedRepository get _repo => ref.read(feedRepositoryProvider);

  @override
  FeedState build() {
    final repo = ref.watch(feedRepositoryProvider);
    _stop();
    ref.onDispose(_stop);
    ref.listen(appForegroundProvider, (_, foreground) {
      _stop();
      if (foreground) unawaited(_start(repo, _generation));
    });
    if (ref.read(appForegroundProvider)) unawaited(_start(repo, _generation));
    return const FeedState();
  }

  void _stop() {
    _generation++;
    _errorTimer?.cancel();
    final old = _subscription;
    _subscription = null;
    unawaited(old?.cancel());
  }

  Future<void> _start(FeedRepository repo, int generation) async {
    // 首屏失败（hub 忙、网络抖动）时按退避重试，不让对话页停在一条错误上。
    var delay = const Duration(seconds: 2);
    while (true) {
      try {
        final page = await repo.load();
        if (!ref.mounted || generation != _generation) return;
        final items = [...page.items]..sort((a, b) => a.atTime.compareTo(b.atTime));
        state = state.copyWith(items: _latestBriefOnly(items), status: page.status, loading: false);
        _subscription = repo.events().listen(
          (event) { if (ref.mounted && generation == _generation) state = applyStreamEvent(state, event); },
          onError: (Object error) { if (generation == _generation) _handleError(error); },
        );
        return;
      } on Object catch (error) {
        if (!ref.mounted || generation != _generation) return;
        _handleError(error, transient: false);
        if (error is HubUnauthorized || error is HubIncompatible) return;
      }
      await Future<void>.delayed(delay);
      if (!ref.mounted || generation != _generation) return;
      final next = delay * 2;
      delay = next > _maxRetryDelay ? _maxRetryDelay : next;
    }
  }

  static const _maxRetryDelay = Duration(seconds: 30);
  /// 操作失败的提示显示这么久后自动收起；首屏连接问题会一直显示到恢复。
  static const errorDisplay = Duration(seconds: 6);
  Timer? _errorTimer;

  void _handleError(Object error, {bool transient = true}) {
    if (!ref.mounted) return;
    _errorTimer?.cancel();
    state = state.copyWith(loading: false, error: error);
    if (error is HubUnauthorized) unawaited(ref.read(hubConnectionProvider.notifier).disconnect());
    if (transient) {
      final generation = _generation;
      _errorTimer = Timer(errorDisplay, () {
        if (ref.mounted && generation == _generation && identical(state.error, error)) state = state.copyWith();
      });
    }
  }

  void setFilter(FeedFilter filter) => state = state.copyWith(filter: filter, error: state.error);

  Future<void> decide(AppCard card, Decision decision, {String? instruction, String? reason, String? choiceId}) async {
    try { await _repo.decide(
        card,
        CardDecisionRequest(
          decision: decision,
          expectedUpdatedAt: card.updatedAt,
          instruction: instruction,
          reason: reason,
          choiceId: choiceId,
        ),
      ); } on Object catch (error) { _handleError(error); rethrow; }
  }

  Future<void> followup(AppCard card) async {
    try { await _repo.followup(card); } on Object catch (error) { _handleError(error); rethrow; }
  }
  Future<void> markBriefRead(BriefItem brief) async {
    if (state.readingBriefs.contains(brief.briefId)) return;
    state = state.copyWith(readingBriefs: {...state.readingBriefs, brief.briefId}, error: state.error);
    try {
      await _repo.markBriefRead(brief.briefId);
      if (ref.mounted) state = state.copyWith(items: [for (final item in state.items) if (item.id != brief.id) item], error: state.error);
    } on Object catch (error) { _handleError(error); rethrow; }
    finally {
      if (ref.mounted) state = state.copyWith(readingBriefs: {...state.readingBriefs}..remove(brief.briefId), error: state.error);
    }
  }
  Future<void> undoNote(String href) async {
    try { await _repo.undoNote(href); } on Object catch (error) { _handleError(error); rethrow; }
  }
  Future<void> say(String text) async {
    try { await _repo.say(text); } on Object catch (error) { _handleError(error); rethrow; }
  }
}

final feedControllerProvider = NotifierProvider<FeedController, FeedState>(FeedController.new);
