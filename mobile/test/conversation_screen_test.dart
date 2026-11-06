import 'dart:convert';
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:xuanwu_mobile/app/providers.dart';
import 'package:xuanwu_mobile/contract/app_contract.dart';
import 'package:xuanwu_mobile/data/feed_repository.dart';
import 'package:xuanwu_mobile/design/theme.dart';
import 'package:xuanwu_mobile/features/feed/conversation_screen.dart';

FeedPage _fixture() =>
    FeedPage.fromJson(jsonDecode(File('contract/fixtures/feed_page.json').readAsStringSync()) as Map<String, Object?>);

Future<void> _pump(WidgetTester tester) async {
  tester.view
    ..physicalSize = const Size(390, 844)
    ..devicePixelRatio = 1;
  addTearDown(tester.view.reset);
  await tester.pumpWidget(ProviderScope(
    overrides: [feedRepositoryProvider.overrideWithValue(DemoFeedRepository(page: _fixture()))],
    child: MaterialApp(theme: buildXwTheme(Brightness.dark), home: const ConversationScreen()),
  ));
  await tester.pumpAndSettle();
}

void main() {
  testWidgets('shows xuanwu speaking first, then the cards', (tester) async {
    await _pump(tester);
    expect(find.textContaining('我没打扰你'), findsOneWidget);
    expect(find.text('孟浩问周三下午能不能一起评审落地页改版'), findsOneWidget);
    expect(find.text('等你 3'), findsOneWidget);
  });

  testWidgets('等你 filter keeps only cards that need a decision', (tester) async {
    await _pump(tester);
    await tester.tap(find.text('等你 3'));
    await tester.pumpAndSettle();
    expect(find.textContaining('我没打扰你'), findsNothing);
    expect(find.text('孟浩问周三下午能不能一起评审落地页改版'), findsOneWidget);
    expect(find.text('修复 movo-web 登录超时'), findsNothing);
  });

  testWidgets('approving a card removes it and xuanwu acknowledges', (tester) async {
    await _pump(tester);
    await tester.ensureVisible(find.text('发送'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('发送'));
    await tester.pumpAndSettle();
    expect(find.text('孟浩问周三下午能不能一起评审落地页改版'), findsNothing);
    expect(find.text('好了。'), findsOneWidget);
  });
}
