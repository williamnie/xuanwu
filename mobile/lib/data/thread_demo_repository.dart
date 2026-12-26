import 'dart:async';

import 'package:flutter/foundation.dart';

import '../contract/app_contract.dart';
import 'feed_repository.dart';
import 'hub_client.dart';
import 'thread_demo_items.dart';
import '../l10n/l10n.dart';

enum ThreadDemoFault { sendFailed, deliveryUnknown, reviseFailed, unauthorized }

/// 设计稿 25 的隔离演示。快照和增量事件取自同一份内存数据。
class ThreadDemoRepository implements FeedRepository, FeedConnectivity, DeliveryHidingRepository, AttachmentRepository, AgentListRepository {
  ThreadDemoRepository({DateTime Function()? clock, this.decisionDelay = const Duration(milliseconds: 300)})
    : _clock = clock ?? DateTime.now;

  final DateTime Function() _clock;
  DateTime now() => _clock();

  final Duration decisionDelay;

  late final List<FeedItem> _items = threadDemoItems(now());
  final _events = StreamController<StreamEvent>.broadcast();
  @override
  final ValueNotifier<bool> online = ValueNotifier(true);
  ThreadDemoFault? _nextFault;

  void inject(ThreadDemoFault fault) {
    _nextFault = fault;
  }

  void setOnline(bool connected) => online.value = connected;

  bool _consume(ThreadDemoFault fault) {
    if (_nextFault != fault) return false;
    _nextFault = null;
    return true;
  }

  void _requireConnection() {
    if (!online.value) throw TimeoutException(tr('m.data.thread_demo_repository.1'));
    if (_consume(ThreadDemoFault.unauthorized)) throw HubUnauthorized();
  }

  AppStatus get _status {
    final cards = _items.whereType<CardItem>().map((item) => item.card);
    return AppStatus(
      waiting: cards.where((card) => card.kind == CardKind.decide).length,
      running: cards.where((card) => card.kind == CardKind.running).length,
      stateText: tr('m.data.thread_demo_repository.2'),
    );
  }

  @override
  Future<FeedPage> load() async {
    _requireConnection();
    return FeedPage(items: List.unmodifiable(_items), status: _status);
  }

  @override
  Stream<StreamEvent> events() => _events.stream;

  @override
  Future<FeedPage> inspect() => load();

  @override
  Future<void> decide(AppCard card, CardDecisionRequest request) async {
    if (decisionDelay > Duration.zero) await Future<void>.delayed(decisionDelay);
    _requireConnection();
    final index = _items.indexWhere((item) => item is CardItem && item.card.id == card.id);
    if (index < 0) throw HubRequestFailed(409, tr('m.data.thread_demo_repository.3'));
    final item = _items[index] as CardItem;
    final current = item.card;
    if (current.updatedAt != request.expectedUpdatedAt) {
      throw HubRequestFailed(409, tr('m.data.thread_demo_repository.4'));
    }
    final actions = [current.primary, ...current.secondary];
    if (!actions.any((action) => action?.decision == request.decision)) {
      throw HubRequestFailed(400, tr('m.data.thread_demo_repository.5'));
    }
    if (request.decision == Decision.requestChanges) {
      if (_consume(ThreadDemoFault.reviseFailed)) {
        throw HubRequestFailed(502, tr('m.data.thread_demo_repository.6'));
      }
      final body = rewriteDemoDraft(current, request.instruction ?? '');
      final revised = AppCard.fromJson({
        ...current.toJson(),
        'body': body,
        'previous_body': current.body,
        'revised_by_user': true,
        'updated_at': current.updatedAtTime.add(const Duration(seconds: 1)).toIso8601String(),
      });
      final replacement = CardItem(id: item.id, at: item.at, card: revised);
      _items[index] = replacement;
      _events.add(FeedUpsert(replacement));
      return;
    }

    if (request.decision == Decision.reject &&
        !current.isAgentPermission &&
        !const ['handled', 'ignore', 'todo'].contains(request.reason)) {
      throw HubRequestFailed(400, tr('m.data.thread_demo_repository.7'));
    }
    if (_consume(ThreadDemoFault.sendFailed)) {
      throw HubRequestFailed(422, tr('m.data.thread_demo_repository.8'));
    }
    final unknown = _consume(ThreadDemoFault.deliveryUnknown);
    _items.removeAt(index);
    if (!unknown) _events.add(FeedRemove(item.id));
    if (current.isAgentPermission && request.decision == Decision.approve) {
      final at = now();
      for (final next in [threadDemoResumedRun(at), threadDemoDelivery(at)]) {
        _items.add(next);
        if (!unknown) _events.add(FeedUpsert(next));
      }
    }
    // 模拟动作已受理但 HTTP 回包及本次增量丢失。查快照即可看到卡片已不再待办。
    if (unknown) throw TimeoutException(tr('m.data.thread_demo_repository.9'));
    _events.add(StatusUpdate(_status));
  }

  final _hiddenDeliveries = <(String, String, int?, String)>{};

  @override
  Future<void> hideDelivery(AppCard card) async {
    _requireConnection();
    final version = (card.id, card.subject.id, card.hideDeliveryRevision, card.updatedAt);
    final index = _items.indexWhere((i) => i is CardItem && i.card.id == card.id);
    if (index < 0 && _hiddenDeliveries.contains(version)) return;
    if (index < 0) throw HubRequestFailed(404, tr('m.data.thread_demo_repository.10'));
    final item = _items[index] as CardItem;
    if (!item.card.canHideDelivery || item.card.subject.id != card.subject.id ||
        item.card.hideDeliveryRevision != card.hideDeliveryRevision || item.card.updatedAt != card.updatedAt) {
      throw HubRequestFailed(409, tr('m.data.thread_demo_repository.11'));
    }
    if (_consume(ThreadDemoFault.sendFailed)) throw HubRequestFailed(422, tr('m.data.thread_demo_repository.12'));
    _hiddenDeliveries.add(version);
    _items.removeAt(index);
    _events.add(FeedRemove(item.id));
  }

  @override
  Future<void> say(String text, {AppCard? card}) => sayWithAttachments(text, const [], card: card);

  @override
  Future<AppAgentList> agents() async {
    _requireConnection();
    return AppAgentList([
      const AppAgent(id: 'codex', name: 'Codex'),
      const AppAgent(id: 'claude', name: 'Claude'),
      AppAgent(id: 'agy', name: 'Antigravity', problem: tr('m.mention.demo_problem')),
    ], projects: const [AppProject(id: 'moka', note: 'linux'), AppProject(id: 'site.js', note: 'linux')]);
  }

  @override
  Future<AppAttachment> upload(String filePath, String filename) async {
    _requireConnection();
    final image = RegExp(r'\.(png|jpe?g|gif|webp)$', caseSensitive: false).hasMatch(filename);
    return AppAttachment(
      id: 'demo-upload-${_uploads++}',
      kind: image ? AttachmentKind.image : AttachmentKind.file,
      name: filename,
      mime: image ? 'image/jpeg' : 'application/octet-stream',
      size: 2048,
    );
  }

  int _uploads = 0;

  @override
  Future<void> sayWithAttachments(String text, List<AppAttachment> attachments, {AppCard? card}) async {
    _requireConnection();
    final at = now().toIso8601String();
    final about = card == null
        ? null
        : MessageAbout(
            cardId: card.id,
            title: card.facts?.where((f) => f.key == 'short_title' || f.label == '短标题').firstOrNull?.value ?? card.headline,
          );
    for (final (speaker, message) in [(Speaker.user, text), (Speaker.xuanwu, tr('m.data.thread_demo_repository.13'))]) {
      final item = MessageItem(
        id: 'thread-message-${_items.length}-$at',
        at: at,
        speaker: speaker,
        text: message,
        about: speaker == Speaker.user ? about : null,
        attachments: speaker == Speaker.user ? attachments : const [],
      );
      _items.add(item);
      _events.add(FeedUpsert(item));
    }
  }

  @override
  Future<void> followup(AppCard card) async => _requireConnection();
  @override
  Future<void> undoNote(String href) async => _requireConnection();
  @override
  Future<void> markBriefRead(int briefId) async => _requireConnection();

  void dispose() {
    online.dispose();
    unawaited(_events.close());
  }
}
