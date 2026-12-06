import 'dart:async';

import 'package:firebase_core/firebase_core.dart';
import 'package:firebase_messaging/firebase_messaging.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../app/providers.dart';
import '../app/router.dart';
import '../contract/app_contract.dart';
import '../data/hub_client.dart';
import '../data/pairing.dart';
import '../l10n/l10n.dart';
import 'feed_state.dart';
import 'thread_state.dart';

const _notifyChannel = MethodChannel('dev.xuanwu/notifications');

/// 通知按钮触发的动作（send = 一键发送草稿；revise = 进 App 改一下）。
class DraftNotificationAction {
  const DraftNotificationAction({
    required this.action,
    required this.cardId,
    required this.expectedUpdatedAt,
    required this.notificationId,
  });

  final String action; // 'send' | 'revise'
  final String cardId;
  final String expectedUpdatedAt;
  final int notificationId;

  factory DraftNotificationAction.fromMap(Map<Object?, Object?> raw) => DraftNotificationAction(
        action: (raw['action'] as String? ?? '').trim(),
        cardId: (raw['cardId'] as String? ?? '').trim(),
        expectedUpdatedAt: (raw['expectedUpdatedAt'] as String? ?? '').trim(),
        notificationId: (raw['notificationId'] as num?)?.toInt() ?? 1001,
      );
}

abstract interface class DraftCardClient {
  Future<AppCard?> fetchCard(String cardId);
  Future<void> approveDraft(String cardId, String expectedUpdatedAt);
}

class HubDraftCardClient implements DraftCardClient {
  HubDraftCardClient(this._client);
  final HubClient _client;

  @override
  Future<AppCard?> fetchCard(String cardId) async {
    try {
      final res = await _client.getJson('/api/app/cards/${Uri.encodeComponent(cardId)}', timeout: const Duration(seconds: 12));
      final raw = res['card'];
      if (raw is Map<String, Object?>) return AppCard.fromJson(raw);
      return null;
    } on HubRequestFailed catch (e) {
      if (e.status == 404) return null;
      rethrow;
    }
  }

  @override
  Future<void> approveDraft(String cardId, String expectedUpdatedAt) async {
    await _client.postJson(
      '/api/app/cards/${Uri.encodeComponent(cardId)}/decision',
      CardDecisionRequest(decision: Decision.approve, expectedUpdatedAt: expectedUpdatedAt).toJson(),
    );
  }
}

abstract interface class DraftNotificationPresenter {
  Future<void> showDraft({
    required int id,
    required String cardId,
    required String expectedUpdatedAt,
    required String title,
    required String body,
    required String sendLabel,
    required String reviseLabel,
  });

  Future<void> updateStatus({
    required int id,
    required String title,
    required String body,
  });

  Future<void> cancel(int id);
}

class MethodChannelDraftNotificationPresenter implements DraftNotificationPresenter {
  const MethodChannelDraftNotificationPresenter();

  @override
  Future<void> showDraft({
    required int id,
    required String cardId,
    required String expectedUpdatedAt,
    required String title,
    required String body,
    required String sendLabel,
    required String reviseLabel,
  }) async {
    try {
      await _notifyChannel.invokeMethod<void>('showDraftNotification', {
        'id': id,
        'cardId': cardId,
        'expectedUpdatedAt': expectedUpdatedAt,
        'title': title,
        'body': body,
        'sendLabel': sendLabel,
        'reviseLabel': reviseLabel,
      });
    } on MissingPluginException {
      // 非 Android 平台或测试环境忽略。
    }
  }

  @override
  Future<void> updateStatus({
    required int id,
    required String title,
    required String body,
  }) async {
    try {
      await _notifyChannel.invokeMethod<void>('updateDraftNotification', {
        'id': id,
        'title': title,
        'body': body,
      });
    } on MissingPluginException {}
  }

  @override
  Future<void> cancel(int id) async {
    try {
      await _notifyChannel.invokeMethod<void>('cancelDraftNotification', {'id': id});
    } on MissingPluginException {}
  }
}

enum DraftSendOutcome { sent, staleConflict, failed }

/// M3.3 核心服务：后台单卡拉取 + 弹带「发送 / 改一下」的本地通知 + 一键发送（409 提示过期重写）。
class DraftNotificationService {
  const DraftNotificationService({
    required this.client,
    required this.presenter,
  });

  final DraftCardClient client;
  final DraftNotificationPresenter presenter;

  static int notificationIdFor(String cardId) => (cardId.hashCode & 0x7fffffff) % 900000 + 1000;

  static bool isSendableDraftCard(AppCard card) =>
      card.kind == CardKind.decide &&
      card.sendsMessage &&
      card.primary?.decision == Decision.approve &&
      (card.cleanBody ?? '').trim().isNotEmpty;

  /// 收到只带 card_id 的 FCM data 推送后，单卡拉取并弹带动作按钮的本地通知。
  Future<bool> handleDataPush(String cardId) async {
    if (cardId.isEmpty || cardId.length > 512) return false;
    final card = await client.fetchCard(cardId);
    if (card == null || !isSendableDraftCard(card)) return false;
    final title = card.destination != null
        ? tr('m.v04.notify.draft_title_to', {'dest': card.destination})
        : card.shortTitle;
    final body = card.cleanBody!.trim();
    await presenter.showDraft(
      id: notificationIdFor(card.id),
      cardId: card.id,
      expectedUpdatedAt: card.updatedAt,
      title: title,
      body: body,
      sendLabel: tr('m.v04.notify.action_send'),
      reviseLabel: tr('m.v04.notify.action_revise'),
    );
    return true;
  }

  /// 点击通知中的「发送」按钮：调用 POST /api/app/cards/:id/decision，409 改为「草稿已过时，正在重写」。
  Future<DraftSendOutcome> handleSendAction({
    required String cardId,
    required String expectedUpdatedAt,
    required int notificationId,
  }) async {
    try {
      await client.approveDraft(cardId, expectedUpdatedAt);
      await presenter.updateStatus(
        id: notificationId,
        title: tr('m.v04.notify.sent_title'),
        body: tr('m.v04.notify.sent_body'),
      );
      return DraftSendOutcome.sent;
    } on HubRequestFailed catch (e) {
      if (e.status == 409) {
        await presenter.updateStatus(
          id: notificationId,
          title: tr('m.v04.notify.stale_title'),
          body: tr('m.v04.notify.stale_body'),
        );
        return DraftSendOutcome.staleConflict;
      }
      await presenter.updateStatus(
        id: notificationId,
        title: tr('m.v04.notify.fail_title'),
        body: e.message,
      );
      return DraftSendOutcome.failed;
    } catch (_) {
      await presenter.updateStatus(
        id: notificationId,
        title: tr('m.v04.notify.fail_title'),
        body: tr('m.v04.notify.fail_body'),
      );
      return DraftSendOutcome.failed;
    }
  }
}

/// FCM 后台 isolate 入口：收到仅含 card_id 的 data 推送后，通过 /api/app/cards/:id 拉单卡弹本地通知。
@pragma('vm:entry-point')
Future<void> firebaseMessagingBackgroundHandler(RemoteMessage message) async {
  if (demoMode) return;
  try {
    if (Firebase.apps.isEmpty) await Firebase.initializeApp();
  } catch (_) {}
  final cardId = message.data['card_id'];
  if (cardId is! String || cardId.isEmpty || cardId.length > 512 || cardId == 'push-test') return;
  final connection = await PairingStore().read();
  if (connection == null) return;
  final hub = HubClient(connection);
  try {
    final service = DraftNotificationService(
      client: HubDraftCardClient(hub),
      presenter: const MethodChannelDraftNotificationPresenter(),
    );
    await service.handleDataPush(cardId);
  } catch (_) {
    // 后台拉卡失败不抛未捕获异常。
  } finally {
    hub.close();
  }
}

/// 前台监听原生通知动作（「发送」或「改一下」）。
final draftNotificationBridgeProvider = Provider<void>((ref) {
  final connection = ref.watch(hubConnectionProvider);
  if (demoMode || connection == null) return;
  var active = true;

  Future<void> dispatch(DraftNotificationAction act) async {
    if (!active || act.cardId.isEmpty) return;
    if (act.action == 'revise') {
      final location = Uri(path: '/', queryParameters: {'focus': act.cardId, 'revise': '1'}).toString();
      ref.read(routerProvider).go(location, extra: DateTime.now().millisecondsSinceEpoch);
      return;
    }
    if (act.action == 'send') {
      final hub = HubClient(connection);
      try {
        final service = DraftNotificationService(
          client: HubDraftCardClient(hub),
          presenter: const MethodChannelDraftNotificationPresenter(),
        );
        await service.handleSendAction(
          cardId: act.cardId,
          expectedUpdatedAt: act.expectedUpdatedAt,
          notificationId: act.notificationId,
        );
        ref.invalidate(feedControllerProvider);
      } finally {
        hub.close();
      }
    }
  }

  _notifyChannel.setMethodCallHandler((call) async {
    if (call.method == 'onNotificationAction' && call.arguments is Map<Object?, Object?>) {
      await dispatch(DraftNotificationAction.fromMap(call.arguments as Map<Object?, Object?>));
    }
  });

  unawaited(Future<void>(() async {
    try {
      final raw = await _notifyChannel.invokeMethod<Object?>('consumeInitialNotificationAction');
      if (raw is Map<Object?, Object?>) {
        await dispatch(DraftNotificationAction.fromMap(raw));
      }
    } on MissingPluginException {
      // 非 Android 平台或测试环境。
    } catch (_) {}
  }));

  ref.onDispose(() {
    active = false;
  });
});
