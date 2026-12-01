import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';
import 'package:xuanwu_mobile/design/theme.dart';
import 'package:xuanwu_mobile/features/pairing/pair_page.dart';
import 'package:xuanwu_mobile/l10n/l10n.dart';
import 'package:xuanwu_mobile/l10n/strings_en.dart';
import 'package:xuanwu_mobile/l10n/strings_zh.dart';

final _placeholder = RegExp(r'\{([a-zA-Z0-9_]+)\}');
final _cjk = RegExp(r'[　-〿一-鿿＀-￯]');

void main() {
  tearDown(() => appLanguage.value = 'zh-CN');
  _guard();

  test('English and Chinese catalogs have the same keys and placeholders', () {
    expect(stringsEn.keys.toSet(), stringsZh.keys.toSet());
    for (final key in stringsZh.keys) {
      Set<String> names(String text) => _placeholder.allMatches(text).map((m) => m[1]!).toSet();
      expect(names(stringsEn[key]!), names(stringsZh[key]!), reason: key);
    }
  });

  test('English copy contains no Chinese', () {
    expect(stringsEn.entries.where((e) => _cjk.hasMatch(e.value)).map((e) => e.key), isEmpty);
  });

  test('tr follows the app language and fills placeholders', () {
    expect(tr('m.features.feed.session_card.2', {'inMinutes': 5}), '5 分钟前');
    expect(withAppLanguage('en-US', () => tr('m.features.feed.session_card.2', {'inMinutes': 5})), '5 min ago');
    expect(normalizeLanguage('en_GB'), 'en-US');
    expect(normalizeLanguage('zh-Hans-CN'), 'zh-CN');
    expect(normalizeLanguage(null), 'zh-CN');
  });

  testWidgets('pairing page renders in English when the hub language is English', (tester) async {
    appLanguage.value = 'en-US';
    final router = GoRouter(initialLocation: '/pair', routes: [
      GoRoute(path: '/pair', builder: (_, _) => PairPage(scannerBuilder: (_) => const SizedBox.shrink())),
    ]);
    addTearDown(router.dispose);
    await tester.pumpWidget(ProviderScope(child: MaterialApp.router(theme: buildXwTheme(Brightness.dark), routerConfig: router)));
    await tester.pumpAndSettle();
    expect(find.textContaining('Hi, I\'m'), findsOneWidget);
    expect(find.textContaining(_cjk), findsNothing);
  });
}

/// 源码里只允许这些中文：旧 hub 没有 intent / key 时按中文标签兜底、hub 原因文案匹配、演示数据里的正则。
const _allowedMarkers = [
  "'短标题'", "'回执'", "'范围'", "'去向'", "'截止'", "'项目'", "'排队中'", "'发送'", "'发到'",
  'label.contains(', "reason == '", "detail == '", 'detail.contains(', 'text.contains(', 'RegExp(',
];

void _guard() {
  test('app source keeps user-facing Chinese in the l10n catalogs', () {
    final offenders = <String>[];
    for (final entity in Directory('lib').listSync(recursive: true)) {
      if (entity is! File || !entity.path.endsWith('.dart') || entity.path.contains('/l10n/')) continue;
      final lines = entity.readAsLinesSync();
      for (var i = 0; i < lines.length; i++) {
        final line = lines[i];
        final code = line.trimLeft().startsWith('//') ? '' : line;
        if (!RegExp(r'''['"][^'"]*[一-鿿]''').hasMatch(code)) continue;
        if (_allowedMarkers.any(code.contains)) continue;
        offenders.add('${entity.path}:${i + 1}: ${line.trim()}');
      }
    }
    expect(offenders, isEmpty);
  });
}
