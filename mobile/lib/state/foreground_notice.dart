import 'dart:async';

import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../app/providers.dart';
import '../contract/app_contract.dart';
import '../contract/agent_session_contract.dart';
import 'assistant_name.dart';
import '../l10n/l10n.dart';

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
        return;
      case CardItem(:final card):
        if (card.kind == CardKind.running || card.isCountdown) return;
        // 普通已完成的 code agent 会话不再弹前台横幅和提示音；只提醒「在问你」。
        if (card.isAgentSession && card.kind != CardKind.decide) return;
        if (previous is CardItem &&
            previous.card.kind == card.kind &&
            (!card.isAgentSession || !card.updatedAtTime.isAfter(previous.card.updatedAtTime))) {
          return;
        }
        final label = card.isAgentSession
            ? (card.kind == CardKind.decide ? tr('m.state.foreground_notice.1') : tr('m.state.foreground_notice.2'))
            : card.isTodo
            ? tr('m.state.foreground_notice.9')
            : (card.kind == CardKind.decide ? tr('m.state.foreground_notice.3') : tr('m.state.foreground_notice.4'));
        final target = card.isAgentSession ? '$agentSessionCardPrefix${card.subject.id}' : card.id;
        _show(
          ForegroundNotice(target, label, title: card.headline),
          version: card.isAgentSession ? card.updatedAtTime : null,
        );
      case BriefItem():
        if (previous == null && item.readAt.isEmpty) {
          _show(ForegroundNotice(item.id, tr('m.state.foreground_notice.5', {'label': item.label})));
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
      ForegroundNotice('$agentSessionCardPrefix${next.id}', tr('m.state.foreground_notice.2'), title: next.title),
      version: DateTime.tryParse(turn.at),
    );
  }

  void fromPush(String id) {
    // App 开着，话已经在眼前了。
    if (id == 'chat') return;
    if (id == 'push-test') {
      _show(ForegroundNotice('push-test', tr('m.state.foreground_notice.6')));
      return;
    }
    _show(
      ForegroundNotice(id, id.startsWith(agentSessionCardPrefix) ? tr('m.state.foreground_notice.7') : tr('m.state.foreground_notice.8', {'v': ref.read(assistantNameProvider)})),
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
