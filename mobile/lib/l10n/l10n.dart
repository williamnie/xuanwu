
import 'package:flutter/foundation.dart';
import 'package:flutter/services.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';

import 'strings_en.dart';
import 'strings_zh.dart';

/// App 的界面语言：跟 hub 的系统语言走（握手 app.meta.v1 的 language）；
/// 没连 hub 时用上次记住的语言，再没有就看手机语言。只认简体中文和英文。
final ValueNotifier<String> appLanguage = ValueNotifier('zh-CN');

const _storage = FlutterSecureStorage();
const _key = 'xuanwu.language';

String normalizeLanguage(String? value) {
  final text = (value ?? '').trim().toLowerCase().replaceAll('_', '-');
  if (text == 'en' || text.startsWith('en-')) return 'en-US';
  return 'zh-CN';
}

/// 启动时调用一次（测试里不调用，保持中文基线）。
Future<void> loadAppLanguage() async {
  String? saved;
  try {
    saved = await _storage.read(key: _key);
  } on PlatformException {
    saved = null;
  }
  appLanguage.value = saved != null ? normalizeLanguage(saved) : normalizeLanguage(PlatformDispatcher.instance.locale.toLanguageTag());
}

/// hub 告诉了系统语言：切换并记住。界面在 XuanwuApp 里按语言整体重建。
Future<void> applyHubLanguage(String? value) async {
  if (value == null || value.isEmpty) return;
  final next = normalizeLanguage(value);
  if (next == appLanguage.value) return;
  appLanguage.value = next;
  try {
    await _storage.write(key: _key, value: next);
  } on PlatformException {
    // 记不住只是下次启动先用手机语言。
  }
}

/// 取界面文案；{name} 占位换成 vars['name']。英文缺词时退回中文，再缺就返回键。
String tr(String key, [Map<String, Object?> vars = const {}]) {
  final template = (appLanguage.value == 'en-US' ? stringsEn[key] : null) ?? stringsZh[key] ?? key;
  if (vars.isEmpty) return template;
  return template.replaceAllMapped(RegExp(r'\{([a-zA-Z0-9_]+)\}'), (m) => '${vars[m[1]] ?? '{${m[1]}}'}');
}

/// 在指定语言下求值（测试用）。
T withAppLanguage<T>(String language, T Function() fn) {
  final previous = appLanguage.value;
  appLanguage.value = normalizeLanguage(language);
  try {
    return fn();
  } finally {
    appLanguage.value = previous;
  }
}
