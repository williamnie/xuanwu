import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import 'composer_attachments.dart';

/// 从其他 App 通过系统分享菜单传入的内容（M3.2：文字/链接/图片）。
class IncomingShare {
  const IncomingShare({this.text = '', this.files = const []});

  final String text;
  final List<LocalFile> files;

  bool get isEmpty => text.trim().isEmpty && files.isEmpty;

  factory IncomingShare.fromChannelMap(Map<Object?, Object?> raw) {
    final text = (raw['text'] as String? ?? '').trim();
    final rawFiles = raw['files'] as List<Object?>? ?? const [];
    final files = <LocalFile>[];
    for (final entry in rawFiles) {
      if (entry is Map<Object?, Object?>) {
        final path = (entry['path'] as String? ?? '').trim();
        final name = (entry['name'] as String? ?? '').trim();
        if (path.isNotEmpty) {
          files.add((path: path, name: name.isNotEmpty ? name : path.split('/').last));
        }
      }
    }
    return IncomingShare(text: text, files: files);
  }
}

class ShareInboxNotifier extends Notifier<IncomingShare?> {
  static const _channel = MethodChannel('dev.xuanwu/share');
  bool _bound = false;

  @override
  IncomingShare? build() {
    if (!_bound) {
      _bound = true;
      _channel.setMethodCallHandler((call) async {
        if (call.method == 'onShareReceived' && call.arguments is Map<Object?, Object?>) {
          receive(IncomingShare.fromChannelMap(call.arguments as Map<Object?, Object?>));
        }
      });
      Future.microtask(_consumeInitial);
    }
    return null;
  }

  Future<void> _consumeInitial() async {
    try {
      final raw = await _channel.invokeMethod<Object?>('consumeInitialShare');
      if (raw is Map<Object?, Object?>) {
        receive(IncomingShare.fromChannelMap(raw));
      }
    } on MissingPluginException {
      // 单元测试或非 Android 平台无原生渠道。
    } catch (_) {}
  }

  void receive(IncomingShare share) {
    if (share.isEmpty) return;
    state = share;
  }

  IncomingShare? take() {
    final current = state;
    if (current != null) state = null;
    return current;
  }
}

final shareInboxProvider = NotifierProvider<ShareInboxNotifier, IncomingShare?>(ShareInboxNotifier.new);
