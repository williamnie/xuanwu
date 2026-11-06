@Tags(['golden'])
library;

import 'dart:convert';
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:xuanwu_mobile/app/providers.dart';
import 'package:xuanwu_mobile/contract/app_contract.dart';
import 'package:xuanwu_mobile/data/feed_repository.dart';
import 'package:xuanwu_mobile/design/theme.dart';
import 'package:xuanwu_mobile/features/feed/conversation_screen.dart';

/// 对照 docs/design/mobile-app/png/01-conversation-{night,day}.png 的截图测试。
///
/// 基线是本工程自己的截图（test/golden/goldens/），设计稿 PNG 是人工对照的参照物；
/// 视觉改动后先和设计稿比对，再 `flutter test --update-goldens --tags golden` 更新基线。
/// 中文字形来自系统 Noto Sans CJK（XUANWU_CJK_FONT 可覆盖路径）；找不到时跳过，避免不同机器出不同图。
const _cjkCandidates = [
  '/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc',
  '/usr/share/fonts/noto-cjk/NotoSansCJK-Regular.ttc',
];

String? _cjkFont() {
  final override = Platform.environment['XUANWU_CJK_FONT'];
  if (override != null && File(override).existsSync()) return override;
  for (final path in _cjkCandidates) {
    if (File(path).existsSync()) return path;
  }
  return null;
}

Future<void> _loadFont(String family, String path) async {
  final bytes = await File(path).readAsBytes();
  await (FontLoader(family)..addFont(Future.value(ByteData.view(bytes.buffer)))).load();
}

FeedPage _fixture() =>
    FeedPage.fromJson(jsonDecode(File('contract/fixtures/feed_page.json').readAsStringSync()) as Map<String, Object?>);

Future<void> _pumpConversation(WidgetTester tester, Brightness brightness, DemoFeedRepository repo) async {
  tester.view
    ..physicalSize = const Size(390, 844)
    ..devicePixelRatio = 1;
  addTearDown(tester.view.reset);
  await tester.pumpWidget(ProviderScope(
    overrides: [feedRepositoryProvider.overrideWithValue(repo)],
    child: MaterialApp(theme: buildXwTheme(brightness), debugShowCheckedModeBanner: false, home: const ConversationScreen()),
  ));
  await tester.pumpAndSettle();
}

void main() {
  final cjk = _cjkFont();

  setUpAll(() async {
    await _loadFont('Plus Jakarta Sans', 'assets/fonts/PlusJakartaSans-Variable.ttf');
    await _loadFont('JetBrains Mono', 'assets/fonts/JetBrainsMono-Variable.ttf');
    // Material 图标字体随 Flutter SDK 分发；测试默认不加载，图标会画成方块。
    final sdk = Platform.environment['FLUTTER_ROOT'];
    final icons = sdk == null ? null : File('$sdk/bin/cache/artifacts/material_fonts/MaterialIcons-Regular.otf');
    if (icons != null && icons.existsSync()) await _loadFont('MaterialIcons', icons.path);
    // 测试环境里未注册的字体名会落到测试默认字体（部分汉字画成方块），所以回落链上的名字全部指向同一个 CJK 字体。
    if (cjk != null) {
      for (final family in xwCjkFallback) {
        await _loadFont(family, cjk);
      }
    }
  });

  for (final brightness in Brightness.values) {
    final name = brightness == Brightness.dark ? 'night' : 'day';
    testWidgets('01 conversation ($name)', (tester) async {
      await _pumpConversation(tester, brightness, DemoFeedRepository(page: _fixture()));
      await expectLater(find.byType(ConversationScreen), matchesGoldenFile('goldens/01-conversation-$name.png'));
    }, skip: cjk == null);
  }
}
