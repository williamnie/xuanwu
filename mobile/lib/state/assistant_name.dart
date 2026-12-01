import 'dart:async';

import 'package:flutter/widgets.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../app/providers.dart';
import '../data/hub_client.dart';
import '../l10n/l10n.dart';

/// 助理的默认名字，也是产品名。用户在「我」里改名后，App 里称呼助理的地方都跟着变；
/// 「升级玄武」「电脑上的玄武」这类指软件本身的文案仍叫玄武。
String get defaultAssistantName => tr('m.state.assistant_name.1');

/// 连上 hub 后读一次握手里的名字；测试可替换。
final assistantNameLoaderProvider = Provider<Future<String?> Function()?>((ref) {
  final connection = ref.watch(hubConnectionProvider);
  if (connection == null) return null;
  return () async {
    final client = HubClient(connection);
    try {
      return (await client.checkMeta()).assistantName;
    } finally {
      client.close();
    }
  };
});

class AssistantNameController extends Notifier<String> {
  @override
  String build() {
    final load = ref.watch(assistantNameLoaderProvider);
    if (load != null) unawaited(_load(load));
    return defaultAssistantName;
  }

  Future<void> _load(Future<String?> Function() load) async {
    try {
      final name = await load();
      if (ref.mounted) set(name);
    } catch (_) {
      // 读不到就先用默认名字；设置页读到后会更新。
    }
  }

  void set(String? name) {
    final trimmed = name?.trim();
    if (trimmed != null && trimmed.isNotEmpty && trimmed != state) state = trimmed;
  }
}

final assistantNameProvider = NotifierProvider<AssistantNameController, String>(AssistantNameController.new);

/// 非 Consumer 组件里读名字（不订阅；改名后页面下次重建时更新）。没有 ProviderScope 时用默认名字。
String assistantNameOf(BuildContext context) {
  try {
    return ProviderScope.containerOf(context, listen: false).read(assistantNameProvider);
  } catch (_) {
    return defaultAssistantName;
  }
}
