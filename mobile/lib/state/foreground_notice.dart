import 'dart:async';

import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../app/providers.dart';
import '../contract/app_contract.dart';
import '../contract/agent_session_contract.dart';

class ForegroundNotice {
  const ForegroundNotice(this.id, this.label, {this.title, this.chat = false});
  final String id, label;
  final String? title;
  final bool chat;
}

final foregroundSoundProvider = Provider<Future<void> Function()>(
  (ref) => () async {
    try {
      await const MethodChannel('dev.xuanwu/device').invokeMethod<void>('playNotificationSound');
    } on MissingPluginException {
      // 未提供原生声音的平台仍显示应用内提醒。
    } on PlatformException {
      // 系统声音不可用时不影响收消息。
    }
  },
);

class ForegroundNotices extends Notifier<ForegroundNotice?> {
  // FCM 只有卡片 ID，SSE 有版本。短时间两条通道到达同一条时只响一次。
  final _recent = <String, ({DateTime time, bool pushOnly})>{};
  // 会话详情轮询通常早于动态卡两分钟，两处用同一个完成时间识别同一轮。
  final _sessionVersions = <String, DateTime>{};
  DateTime? _lastSound;

  @override
  ForegroundNotice? build() {
    ref.watch(hubConnectionProvider);
    _recent.clear();
    _sessionVersions.clear();
    _lastSound = null;
    return null;
  }

  void fromFeed(FeedItem item, FeedItem? previous) {
    switch (item) {
      case MessageItem():
        if (item.speaker == Speaker.xuanwu && previous == null) {
          _show(ForegroundNotice(item.id, '玄武有新回复', chat: true));
        }
      case CardItem(:final card):
        if (card.kind == CardKind.running) return;
        if (previous is CardItem &&
            previous.card.kind == card.kind &&
            (!card.isAgentSession || !card.updatedAtTime.isAfter(previous.card.updatedAtTime))) {
          return;
        }
        final label = card.isAgentSession
            ? (card.kind == CardKind.decide ? '会话在问你' : '会话有新回复')
            : (card.kind == CardKind.decide ? '有新的待处理事项' : '有新的交付');
        final target = card.isAgentSession ? '$agentSessionCardPrefix${card.subject.id}' : card.id;
        _show(
          ForegroundNotice(target, label, title: card.headline),
          version: card.isAgentSession ? card.updatedAtTime : null,
        );
      case BriefItem():
        if (previous == null && item.readAt.isEmpty) {
          _show(ForegroundNotice(item.id, '收到新${item.label}'));
        }
    }
  }

  void sessionUpdated(AgentSession? previous, AgentSession next) {
    if (previous == null || previous.id != next.id) return;
    final turn = next.turns.where((t) => t.assistant?.isNotEmpty == true).lastOrNull;
    if (turn == null) return;
    final last = previous.turns.where((t) => t.assistant?.isNotEmpty == true).lastOrNull;
    if (last != null && turn.seq <= last.seq) return;
    _show(
      ForegroundNotice('$agentSessionCardPrefix${next.id}', '会话有新回复', title: next.title),
      version: DateTime.tryParse(turn.at),
    );
  }

  void fromPush(String id) {
    if (id == 'push-test') {
      _show(const ForegroundNotice('push-test', '已收到测试通知'));
      return;
    }
    _show(
      ForegroundNotice(id, id.startsWith(agentSessionCardPrefix) ? '会话有新消息' : '玄武有新动态'),
      pushOnly: true,
    );
  }

  void removed(FeedItem? item) {
    if (item == null || (item is CardItem && item.card.isAgentSession)) return;
    if (state?.id == (item is CardItem ? item.card.id : item.id)) clear();
  }

  void _show(ForegroundNotice notice, {bool pushOnly = false, DateTime? version}) {
    if (!ref.read(appForegroundProvider)) return;
    if (version != null) {
      final seen = _sessionVersions[notice.id];
      if (seen != null && !version.isAfter(seen)) return;
      _sessionVersions.remove(notice.id);
      _sessionVersions[notice.id] = version;
      if (_sessionVersions.length > 200) _sessionVersions.remove(_sessionVersions.keys.first);
    }
    final now = DateTime.now();
    _recent.removeWhere((_, entry) => now.difference(entry.time) >= const Duration(minutes: 1));
    final previous = _recent[notice.id];
    if (previous != null && (pushOnly || previous.pushOnly)) {
      if (!pushOnly) {
        _recent[notice.id] = (time: now, pushOnly: false);
        if (state?.id == notice.id) state = notice;
      }
      return;
    }
    _recent[notice.id] = (time: now, pushOnly: pushOnly);
    state = notice;
    if (_lastSound == null || now.difference(_lastSound!) >= const Duration(seconds: 2)) {
      _lastSound = now;
      unawaited(ref.read(foregroundSoundProvider)());
    }
  }

  void clear() => state = null;
}

final foregroundNoticesProvider = NotifierProvider<ForegroundNotices, ForegroundNotice?>(
  ForegroundNotices.new,
);
