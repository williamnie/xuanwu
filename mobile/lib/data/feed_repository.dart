import 'dart:io';
import 'dart:async';
import 'dart:convert';

import 'package:flutter/foundation.dart' show ValueListenable, ValueNotifier;
import 'package:flutter/services.dart' show rootBundle;

import '../contract/app_contract.dart';
import 'hub_client.dart';

/// 对话流的数据来源。界面和状态只依赖这个接口。
abstract interface class FeedRepository {
  /// 首屏：最近一页对话流与状态条。
  Future<FeedPage> load();

  /// 实时更新；连接断开时内部重连，直到订阅取消。
  Stream<StreamEvent> events();

  /// 对一张卡做决定（发送 / 改一下 / 不用 / 稍后 / 以后直接做）。
  Future<void> decide(AppCard card, CardDecisionRequest request);

  /// 对玄武说一句话。
  Future<void> say(String text, {AppCard? card});
  Future<void> followup(AppCard card);
  Future<void> undoNote(String href);
  Future<void> markBriefRead(int briefId);
}

/// 对话附件（2026-11-28）：先逐个上传，再随一句话发给玄武。演示和测试的数据源可以不实现。
abstract interface class AttachmentRepository {
  Future<AppAttachment> upload(String filePath, String filename);
  Future<void> sayWithAttachments(String text, List<AppAttachment> attachments, {AppCard? card});
}

abstract interface class DeliveryHidingRepository {
  Future<void> hideDelivery(AppCard card);
}

extension FeedDeliveryHiding on FeedRepository {
  Future<void> hideDelivery(AppCard card) {
    if (this case final DeliveryHidingRepository repository) return repository.hideDelivery(card);
    throw UnsupportedError('当前数据源不支持收起交付');
  }
}

/// 当前前台信息流已连接，且已补齐重连快照。旧首页无需监听。
abstract interface class FeedConnectivity {
  ValueListenable<bool> get online;
  /// 只看此刻的快照，不改变 SSE 的补拉游标。
  Future<FeedPage> inspect();
}

/// 连接真实 hub。
///
/// M1 hub 接口（形状见 backend-ts/src/app/appContract.ts）：
///   GET  /api/app/feed                    → app.feed_page.v1
///   GET  /api/app/events                  → SSE，每条 data 是 app.stream_event.v1
///   POST /api/app/cards/:id/decision      ← app.card_decision.v1
///   POST /api/app/messages                ← app.say.v1
class HubFeedRepository implements FeedRepository, FeedConnectivity, DeliveryHidingRepository, AttachmentRepository {
  HubFeedRepository(this.client, {
    this.reconnectDelay = const Duration(seconds: 2),
    this.heartbeatTimeout = const Duration(seconds: 20),
  });

  @override
  Future<void> hideDelivery(AppCard card) async {
    final revision = card.hideDeliveryRevision;
    if (!card.canHideDelivery || revision == null) throw const HubRequestFailed(400, '此卡不支持收起交付');
    await client.postJson('/api/app/cards/${Uri.encodeComponent(card.id)}/hide', HideDeliveryRequest(
      handoffId: card.subject.id, expectedRevision: revision, expectedUpdatedAt: card.updatedAt,
    ).toJson());
  }

  @override
  Future<void> followup(AppCard card) => client.postJson('/api/app/cards/${Uri.encodeComponent(card.id)}/followup', {'expected_updated_at': card.updatedAt});
  @override
  Future<void> undoNote(String href) {
    if (!RegExp(r'^/api/app/notes/[a-zA-Z0-9-]+/undo$').hasMatch(href)) throw const FormatException('unsupported note link');
    return client.postJson(href, {});
  }
  final HubClient client;
  final Duration reconnectDelay;
  final Duration heartbeatTimeout;
  final Set<String> _knownIds = {};
  @override
  final ValueNotifier<bool> online = ValueNotifier(false);
  int _streamGeneration = 0;

  @override
  Future<void> markBriefRead(int briefId) => client.postJson('/api/app/briefs/$briefId/read', {});

  @override
  Future<FeedPage> load() async {
    final page = await inspect();
    _knownIds..clear()..addAll(page.items.map((item) => item.id));
    return page;
  }

  @override
  Future<FeedPage> inspect() async => FeedPage.fromJson(await client.getJson('/api/app/feed', timeout: const Duration(seconds: 15)));

  @override
  Stream<StreamEvent> events() async* {
    final generation = ++_streamGeneration;
    try {
      while (true) {
        try {
          var connected = false;
          await for (final data in client.openEventStream('/api/app/events', idleTimeout: heartbeatTimeout)) {
            if (!connected) {
              connected = true;
              final previous = {..._knownIds};
              final page = await load();
              for (final id in previous.difference(_knownIds)) { yield FeedRemove(id); }
              for (final item in page.items) { yield FeedUpsert(item); }
              if (generation == _streamGeneration) online.value = true;
              yield StatusUpdate(page.status);
              // The server's first event is the connection status, preceding this snapshot.
              continue;
            }
            final StreamEvent event;
            try {
              event = StreamEvent.fromJson(jsonDecode(data) as Json);
            } on FormatException {
              continue; // 新版 hub 的未知事件或卡片类型：跳过这一条，不当成断线重连。
            }
            if (event is FeedUpsert) _knownIds.add(event.item.id);
            if (event is FeedRemove) _knownIds.remove(event.id);
            yield event;
          }
        } on HubUnauthorized {
          rethrow;
        } on Object {
          // 断线或解析失败：稍后重连。每次重连收到握手事件后重新 load()，补齐断线期间的变化。
        }
        if (generation == _streamGeneration) online.value = false;
        await Future<void>.delayed(reconnectDelay);
      }
    } finally {
      if (generation == _streamGeneration) online.value = false;
    }
  }

  @override
  Future<void> decide(AppCard card, CardDecisionRequest request) =>
      client.postJson('/api/app/cards/${Uri.encodeComponent(card.id)}/decision', request.toJson());

  @override
  Future<void> say(String text, {AppCard? card}) => sayWithAttachments(text, const [], card: card);

  @override
  Future<AppAttachment> upload(String filePath, String filename) async =>
      AppAttachment.fromJson(await client.postFile('/api/app/uploads', filePath, filename));

  @override
  Future<void> sayWithAttachments(String text, List<AppAttachment> attachments, {AppCard? card}) async {
    var accepted = false;
    try {
      await for (final data in client.postEventStream(
        '/api/app/messages',
        SayRequest(text, card: card, attachments: attachments).toJson(),
        handshakeTimeout: const Duration(seconds: 20),
        idleTimeout: const Duration(seconds: 45),
      )) {
        try {
          final decoded = jsonDecode(data);
          if (decoded is Map<String, Object?>) {
            final type = decoded['type'];
            if (type == 'accepted' || type == 'delta' || type == 'completed' || decoded['ok'] == true) {
              accepted = true;
            }
            if (type == 'failed' && !accepted) {
              final message = decoded['message'] is String ? decoded['message'] as String : '请求没有成功';
              throw HubRequestFailed(500, message);
            }
          }
        } on FormatException {
          // 忽略无法解析的增量帧，继续等待后续事件或流结束。
        }
      }
    } on HubUnauthorized {
      rethrow;
    } on Object {
      // 后端已明确受理并落库，后续回复会由 /api/app/events 持续同步，不再误报未确认或回填草稿。
      if (accepted) return;
      rethrow;
    }
  }
}

/// 演示数据：读取 `contract/fixtures/`（与后端合同测试共用），不连网络。
/// 用 `--dart-define=XUANWU_DEMO=true` 启动，也用于 widget / golden 测试。
class DemoFeedRepository implements FeedRepository, AttachmentRepository {
  /// [page] 供测试直接注入；为空时从 assets 读取。
  DemoFeedRepository({FeedPage? page, this.script = const [], this.clock}) : _page = page; // ignore: prefer_initializing_formals

  /// 可选的展示时钟，供测试固定相对时间。
  final DateTime Function()? clock;

  @override
  Future<void> followup(AppCard card) async {}
  @override
  Future<void> undoNote(String href) async {}
  @override
  Future<void> markBriefRead(int briefId) async {
    for (final item in _page?.items.whereType<BriefItem>() ?? const <BriefItem>[]) {
      if (item.briefId == briefId) _events.add(FeedRemove(item.id));
    }
  }
  FeedPage? _page;

  /// 演示时依次播放的实时事件。
  final List<StreamEvent> script;

  final _events = StreamController<StreamEvent>.broadcast();

  @override
  Future<FeedPage> load() async =>
      _page ??= FeedPage.fromJson(jsonDecode(await rootBundle.loadString('contract/fixtures/feed_page.json')) as Json);

  @override
  Stream<StreamEvent> events() async* {
    for (final event in script) {
      yield event;
    }
    yield* _events.stream;
  }

  @override
  Future<void> decide(AppCard card, CardDecisionRequest request) async {
    // 演示：做了决定的卡从流里拿掉，并由玄武回一句。
    _events.add(FeedRemove(_itemIdFor(card)));
    _events.add(FeedUpsert(MessageItem(
      id: 'demo-${DateTime.now().microsecondsSinceEpoch}',
      at: DateTime.now().toUtc().toIso8601String(),
      speaker: Speaker.xuanwu,
      text: request.decision == Decision.requestChanges ? '好，我按「${request.instruction}」改一下。' : '好了。',
    )));
  }

  @override
  Future<void> say(String text, {AppCard? card}) => sayWithAttachments(text, const [], card: card);

  @override
  Future<AppAttachment> upload(String filePath, String filename) async {
    final size = await File(filePath).length();
    final image = RegExp(r'\.(png|jpe?g|gif|webp)$', caseSensitive: false).hasMatch(filename);
    return AppAttachment(id: 'demo-upload-${DateTime.now().microsecondsSinceEpoch}', kind: image ? AttachmentKind.image : AttachmentKind.file,
        name: filename, mime: image ? 'image/jpeg' : 'application/octet-stream', size: size);
  }

  @override
  Future<void> sayWithAttachments(String text, List<AppAttachment> attachments, {AppCard? card}) async {
    final now = DateTime.now().toUtc().toIso8601String();
    _events.add(FeedUpsert(MessageItem(id: 'demo-u-$now', at: now, speaker: Speaker.user, text: text, attachments: attachments)));
  }

  String _itemIdFor(AppCard card) {
    for (final item in _page?.items ?? const <FeedItem>[]) {
      if (item is CardItem && item.card.id == card.id) return item.id;
    }
    return card.id;
  }
}
