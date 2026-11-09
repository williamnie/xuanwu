import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';

const _storage = FlutterSecureStorage();
const _key = 'xuanwu.theme_mode';

Future<ThemeMode> readThemeMode() async {
  try {
    final value = await _storage.read(key: _key);
    return ThemeMode.values.asNameMap()[value] ?? ThemeMode.system;
  } on PlatformException {
    return ThemeMode.system;
  }
}

final initialThemeModeProvider = Provider<ThemeMode>((ref) => ThemeMode.system);
final themeModeProvider = NotifierProvider<ThemeModeController, ThemeMode>(
  ThemeModeController.new,
);

class ThemeModeController extends Notifier<ThemeMode> {
  Future<void> _pending = Future.value();

  @override
  ThemeMode build() => ref.read(initialThemeModeProvider);

  Future<void> select(ThemeMode mode) {
    // 快速连续点选时按顺序保存，让重启后的主题与最后一次成功选择一致。
    final saved = _pending.then((_) async {
      if (state == mode) return;
      await _storage.write(key: _key, value: mode.name);
      state = mode;
    });
    _pending = saved.catchError((Object _) {});
    return saved;
  }
}
