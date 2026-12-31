import 'dart:async';

import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../app/providers.dart';
import 'assistant_name.dart';
import 'foreground_notice.dart';
import 'queued_work.dart';
import '../contract/app_contract.dart';
import '../data/feed_repository.dart';
import '../data/hub_client.dart';
import '../data/thread_decision_guard.dart';
import '../design/widgets.dart' show FeedFilter;
import '../l10n/l10n.dart';

/// 对话流状态：按时间从早到晚排列；同一 id 只有一项（卡片原地更新，ADR 2.2）。
class FeedState {
  const FeedState({
    this.items = const [],
    this.status = AppStatus.empty,
    this.filter = FeedFilter.all,
    this.loading = true,
    this.error,
    this.readingBriefs = const {},
    this.liveReplies = const {},
  });

  final List<FeedItem> items;
  final AppStatus status;
  final FeedFilter filter;
  final bool loading;
  final Object? error;
  final Set<int> readingBriefs;

  /// 还在生成的回复（消息 id）：这些回复上方显示「正在想 / 正在调用」和转圈。
  final Set<String> liveReplies;

  /// 当前筛选下显示的项（ADR 2.1：等你 = 要你定的卡；在跑 = 在跑卡）。
  List<FeedItem> get visible => switch (filter) {
        FeedFilter.all => items,
        FeedFilter.waiting => [for (final i in items) if (i is CardItem && i.card.needsYou) i],
        FeedFilter.running => runningWorkItems(items),
      };

  FeedState copyWith({List<FeedItem>? items, AppStatus? status, FeedFilter? filter, bool? loading, Object? error, Set<int>? readingBriefs, Set<String>? liveReplies}) => FeedState(
        items: items ?? this.items,
        status: status ?? this.status,
        filter: filter ?? this.filter,
        loading: loading ?? this.loading,
        error: error,
        readingBriefs: readingBriefs ?? this.readingBriefs,
        liveReplies: liveReplies ?? this.liveReplies,
      );
}

// Hub 用同一轮的 ID 后缀 :0、:1 区分提问和回复，两条记录可能精确到同一毫秒。
int compareFeedItems(FeedItem a, FeedItem b) {
  final time = a.atTime.compareTo(b.atTime);
  return time != 0 ? time : a.id.compareTo(b.id);
}

String? _turnPrefix(String id) {
  final colon = id.lastIndexOf(':');
  if (colon <= 0) return null;
  final suffix = id.substring(colon + 1);
  return (suffix == '0' || suffix == '1') ? id.substring(0, colon) : null;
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
      items.sort(compareFeedItems);
      return state.copyWith(items: _latestBriefOnly(items), error: state.error);
    case FeedRemove(:final id):
      return state.copyWith(items: [for (final i in state.items) if (i.id != id) i], error: state.error);
    case StatusUpdate(:final status):
      return state.copyWith(status: status, error: state.error);
  }
}

class FeedController extends Notifier<FeedState> {
  StreamSubscription<StreamEvent>? _subscription;
  StreamSubscription<LiveReply>? _liveSubscription;
  /// 正在逐字显示的回复：id → 本地累积的全文和工具。流结束后交还信息流推来的版本。
  final _live = <String, LiveReply>{};
  int _generation = 0;

  FeedRepository get _repo => ref.read(feedRepositoryProvider);

  // Notifier 实例会跨依赖重建保留。异步请求只可修改发起时的配对和状态。
  bool Function() _currentSession() {
    final owner = ref;
    final connection = owner.read(hubConnectionProvider);
    return () => owner.mounted && identical(owner.read(hubConnectionProvider), connection);
  }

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
    final live = _liveSubscription;
    _liveSubscription = null;
    _live.clear();
    unawaited(live?.cancel());
  }

  /// 计算实时占位回复的时间戳：优先用服务端 `accepted` 给出的时间；
  /// 旧版 hub 未提供时，保证不早于同轮用户消息及当前流最新项，避免手机与服务端时钟偏差导致「正在想」排到用户消息前面。
  String _placeholderAt(LiveReply reply) {
    final serverAt = reply.at;
    if (serverAt != null && serverAt.isNotEmpty) return serverAt;
    var anchor = DateTime.now().toUtc();
    final turn = _turnPrefix(reply.id);
    if (turn != null) {
      final userMsg = state.items.whereType<MessageItem>().where((i) => i.id == '$turn:0').firstOrNull;
      if (userMsg != null && userMsg.atTime.isAfter(anchor)) anchor = userMsg.atTime;
    }
    if (state.items.isNotEmpty) {
      final latest = state.items.last.atTime;
      if (latest.isAfter(anchor)) anchor = latest;
    }
    return anchor.toIso8601String();
  }

  /// 打字机效果：用发言请求自己的流里的增量先显示回复和工具；信息流推来的较旧版本（服务端每 0.5 秒合并一次）不回退已显示的内容。
  void _applyLive(LiveReply reply) {
    if (reply.done) {
      _live.remove(reply.id);
      state = state.copyWith(liveReplies: {...state.liveReplies}..remove(reply.id), error: state.error);
      return;
    }
    _live[reply.id] = reply;
    final existing = state.items.whereType<MessageItem>().where((item) => item.id == reply.id).firstOrNull;
    final merged = _mergeLive(existing ?? MessageItem(id: reply.id, at: _placeholderAt(reply), speaker: Speaker.xuanwu, text: ''), reply);
    final live = state.liveReplies.contains(reply.id) ? state.liveReplies : {...state.liveReplies, reply.id};
    state = applyStreamEvent(state.copyWith(liveReplies: live, error: state.error), FeedUpsert(merged));
  }

  /// 收到用户消息 `<turn>:0` 时，若同轮本地占位回复 `<turn>:1` 尚未被服务端时间戳覆盖且早于用户消息，
  /// 将占位回复对齐到用户消息时间，防止本地时钟偏慢导致顺序倒挂。
  FeedState _alignPendingLiveReplyAfterUser(FeedState next, StreamEvent event) {
    if (event case FeedUpsert(item: final MessageItem userItem)) {
      if (!userItem.id.endsWith(':0')) return next;
      final turn = _turnPrefix(userItem.id);
      if (turn == null) return next;
      final replyId = '$turn:1';
      if (!_live.containsKey(replyId)) return next;
      final pending = next.items.whereType<MessageItem>().where((i) => i.id == replyId).firstOrNull;
      if (pending == null || !pending.atTime.isBefore(userItem.atTime)) return next;
      final aligned = MessageItem(
        id: pending.id,
        at: userItem.at,
        speaker: pending.speaker,
        text: pending.text,
        links: pending.links,
        about: pending.about,
        attachments: pending.attachments,
        tools: pending.tools,
      );
      return applyStreamEvent(next, FeedUpsert(aligned));
    }
    return next;
  }

  /// 本地累积的比信息流里的新（更长的同前缀文字、更多或更新的工具）时用本地的。
  static MessageItem _mergeLive(MessageItem item, LiveReply live) {
    final text = live.text.length > item.text.length && live.text.startsWith(item.text) ? live.text : item.text;
    final tools = live.tools.length >= item.tools.length ? live.tools : item.tools;
    if (identical(text, item.text) && _sameTools(tools, item.tools)) return item;
    return MessageItem(id: item.id, at: item.at, speaker: item.speaker, text: text,
        links: item.links, about: item.about, attachments: item.attachments, tools: tools);
  }

  static bool _sameTools(List<ToolActivity> a, List<ToolActivity> b) {
    if (a.length != b.length) return false;
    for (var i = 0; i < a.length; i++) {
      if (a[i] != b[i]) return false;
    }
    return true;
  }

  StreamEvent _keepLiveText(StreamEvent event) {
    if (event case FeedUpsert(item: final MessageItem item)) {
      final live = _live[item.id];
      if (live != null) return FeedUpsert(_mergeLive(item, live));
    }
    return event;
  }

  // 只接收当前连接的语言。重新读握手里的名字，避免把用户起的名字当成默认名翻译。
  void _syncLanguage(AppStatus status) {
    final language = status.language;
    if (language == null || language.isEmpty || normalizeLanguage(language) == appLanguage.value) return;
    unawaited(applyHubLanguage(language));
    ref.invalidate(assistantNameProvider);
  }

  Future<void> _start(FeedRepository repo, int generation) async {
    // 首屏失败（hub 忙、网络抖动）时按退避重试，不让对话页停在一条错误上。
    final isCurrent = _currentSession();
    var delay = const Duration(seconds: 2);
    while (true) {
      try {
        final page = await repo.load();
        if (!isCurrent() || generation != _generation) return;
        _syncLanguage(page.status);
        final items = [...page.items]..sort(compareFeedItems);
        // 在后台时收不到「答完了」那一声，重新取过就从头算；还在答的，下一个字会再标上。
        state = state.copyWith(items: _latestBriefOnly(items), status: page.status, loading: false, liveReplies: const {});
        if (repo case final LiveReplyRepository live) {
          _liveSubscription = live.liveReplies.listen((reply) {
            if (isCurrent() && generation == _generation) _applyLive(reply);
          });
        }
        _subscription = repo.events().listen(
          (raw) {
            if (!isCurrent() || generation != _generation) return;
            if (raw is StatusUpdate) _syncLanguage(raw.status);
            final event = _keepLiveText(raw);
            final before = state;
            state = _alignPendingLiveReplyAfterUser(applyStreamEvent(before, event), event);
            if (event case FeedUpsert(:final item)) {
              final previous = before.items.where((old) => old.id == item.id ||
                  (item is CardItem && old is CardItem && old.card.id == item.card.id)).firstOrNull;
              ref.read(foregroundNoticesProvider.notifier).fromFeed(item, previous);
            } else if (event case FeedRemove(:final id)) {
              ref.read(foregroundNoticesProvider.notifier).removed(
                before.items.where((item) => item.id == id).firstOrNull,
              );
            }
          },
          onError: (Object error) { if (isCurrent() && generation == _generation) _handleError(error); },
        );
        return;
      } on Object catch (error) {
        if (!isCurrent() || generation != _generation) return;
        _handleError(error, transient: false);
        if (error is HubUnauthorized || error is HubIncompatible) return;
      }
      await Future<void>.delayed(delay);
      if (!isCurrent() || generation != _generation) return;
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
    if (error is HubUnauthorized) {
      if (demoMode) {
        ref.read(demoPairingExpiredProvider.notifier).set(true);
      } else {
        unawaited(ref.read(hubConnectionProvider.notifier).disconnect());
      }
    }
    if (transient) {
      final generation = _generation;
      _errorTimer = Timer(errorDisplay, () {
        if (ref.mounted && generation == _generation && identical(state.error, error)) state = state.copyWith();
      });
    }
  }

  /// 只补入查到的更新版本，不用较旧的 HTTP 快照覆盖同时到达的 SSE。
  void acceptInspectedCard(CardItem item) {
    final existing = state.items.whereType<CardItem>().where((i) => i.card.id == item.card.id).firstOrNull;
    if (existing != null && item.card.updatedAtTime.isAfter(existing.card.updatedAtTime)) {
      state = applyStreamEvent(state, FeedUpsert(item));
    }
  }

  /// 跨端 409 冲突后用最新快照替换信息流，清除已被其他设备处理掉的旧卡并补入新版。
  void reconcileSnapshot(FeedPage page) {
    final items = [...page.items]..sort(compareFeedItems);
    state = state.copyWith(items: _latestBriefOnly(items), status: page.status, error: state.error);
  }

  void removeAcknowledgedCard(CardItem item) {
    final existing = state.items.whereType<CardItem>().where((i) => i.id == item.id).firstOrNull;
    if (existing != null && existing.card.kind == item.card.kind && existing.card.id == item.card.id &&
        existing.card.updatedAt == item.card.updatedAt && existing.card.subject.id == item.card.subject.id &&
        existing.card.hideDeliveryRevision == item.card.hideDeliveryRevision) {
      state = applyStreamEvent(state, FeedRemove(item.id));
    }
  }

  void reportUnauthorized(HubUnauthorized error) => _handleError(error);

  void setFilter(FeedFilter filter) => state = state.copyWith(filter: filter, error: state.error);

  Future<void> decide(AppCard card, Decision decision, {String? instruction, String? reason, String? choiceId, bool guardDelivery = false}) async {
    final repo = _repo;
    final guard = ThreadDecisionGuard.forRepository(repo);
    final isCurrent = _currentSession();
    try {
      if (guardDelivery) {
        await guard.reserve(card.id, card.updatedAt);
      } else if ((await guard.restore()).containsKey(card.id)) {
        throw HubRequestFailed(423, tr('m.state.feed_state.1'));
      }
    } catch (error) {
      final failure = error is HubRequestFailed ? error :
          HubRequestFailed(423, tr('m.state.feed_state.2'));
      if (isCurrent()) _handleError(failure);
      throw failure;
    }
    try {
      if (!isCurrent()) throw HubUnauthorized();
      final send = repo.decide(card, CardDecisionRequest(
        decision: decision, expectedUpdatedAt: card.updatedAt, instruction: instruction, reason: reason, choiceId: choiceId,
      ));
      if (guardDelivery) {
        await send.timeout(const Duration(seconds: 30));
      } else {
        await send;
      }
    } catch (error) {
      if (guardDelivery && !deliveryMayBeUnknown(error)) await guard.release(card.id, card.updatedAt);
      if (isCurrent()) _handleError(error);
      rethrow;
    }
    if (guardDelivery) await guard.release(card.id, card.updatedAt);
  }

  Future<void> _send(Future<void> Function(FeedRepository repository) request) async {
    final isCurrent = _currentSession();
    try {
      await request(_repo);
    } on Object catch (error) {
      if (isCurrent()) _handleError(error);
      rethrow;
    }
  }

  Future<void> hideDelivery(AppCard card) => _send((repo) => repo.hideDelivery(card).timeout(const Duration(seconds: 15)));
  Future<void> followup(AppCard card) => _send((repo) => repo.followup(card));
  Future<void> undoNote(String href) => _send((repo) => repo.undoNote(href));
  Future<void> say(String text, {AppCard? card, List<AppAttachment> attachments = const []}) => _send((repo) {
    if (attachments.isEmpty) return repo.say(text, card: card);
    if (repo is! AttachmentRepository) throw HubRequestFailed(400, tr('m.state.feed_state.3'));
    return (repo as AttachmentRepository).sayWithAttachments(text, attachments, card: card);
  });

  Future<void> markBriefRead(BriefItem brief) async {
    if (state.readingBriefs.contains(brief.briefId)) return;
    final isCurrent = _currentSession();
    state = state.copyWith(readingBriefs: {...state.readingBriefs, brief.briefId}, error: state.error);
    try {
      await _send((repo) => repo.markBriefRead(brief.briefId));
      if (isCurrent()) state = state.copyWith(items: [for (final item in state.items) if (item.id != brief.id) item], error: state.error);
    } finally {
      if (isCurrent()) state = state.copyWith(readingBriefs: {...state.readingBriefs}..remove(brief.briefId), error: state.error);
    }
  }
}

final feedControllerProvider = NotifierProvider<FeedController, FeedState>(FeedController.new);

/// 网络中断或网关响应不能证明对端没有执行。423 是本机未决保护。
bool deliveryMayBeUnknown(Object error) => error is! HubUnauthorized &&
    (error is! HubRequestFailed || error.status >= 500 || const {408, 423}.contains(error.status));
