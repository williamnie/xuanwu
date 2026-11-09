import 'dart:io';

import 'package:flutter/services.dart';
import 'package:xuanwu_mobile/design/theme.dart';

const _cjkCandidates = [
  '/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc',
  '/usr/share/fonts/noto-cjk/NotoSansCJK-Regular.ttc',
];

String? goldenCjkFont() {
  final override = Platform.environment['XUANWU_CJK_FONT'];
  if (override != null && File(override).existsSync()) return override;
  for (final path in _cjkCandidates) {
    if (File(path).existsSync()) return path;
  }
  return null;
}

Future<void> _loadFont(String family, String path) async {
  final bytes = await File(path).readAsBytes();
  await (FontLoader(
    family,
  )..addFont(Future.value(ByteData.view(bytes.buffer)))).load();
}

Future<void> loadGoldenFonts(String? cjk) async {
  await _loadFont(
    'Plus Jakarta Sans',
    'assets/fonts/PlusJakartaSans-Variable.ttf',
  );
  await _loadFont('JetBrains Mono', 'assets/fonts/JetBrainsMono-Variable.ttf');
  // Material 图标字体随 Flutter SDK 分发；测试默认不加载，图标会画成方块。
  final sdk = Platform.environment['FLUTTER_ROOT'];
  final icons = sdk == null
      ? null
      : File(
          '$sdk/bin/cache/artifacts/material_fonts/MaterialIcons-Regular.otf',
        );
  if (icons != null && icons.existsSync()) {
    await _loadFont('MaterialIcons', icons.path);
  }
  // 测试环境里未注册的字体名会落到测试默认字体（部分汉字画成方块），所以回落链上的名字全部指向同一个 CJK 字体。
  if (cjk != null) {
    for (final family in xwCjkFallback) {
      await _loadFont(family, cjk);
    }
  }
}
