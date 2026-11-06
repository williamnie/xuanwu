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
    expect(find.textContaining('第 1 件，共'), findsOneWidget);
    expect(find.text('跳过'), findsOneWidget);
  });

  testWidgets('改一下 focuses the composer with a card reference instead of a dialog', (tester) async {
    await _pump(tester);
    await tester.ensureVisible(find.text('改一下'));
    await tester.tap(find.text('改一下'));
    await tester.pumpAndSettle();
    expect(find.byType(AlertDialog), findsNothing);
    expect(find.textContaining('正在改：'), findsOneWidget);
    expect(find.text('哪里要改？说一句就行'), findsOneWidget);
    await tester.tap(find.byTooltip('不改了'));
    await tester.pumpAndSettle();
    expect(find.textContaining('正在改：'), findsNothing);
  });

  testWidgets('不用 asks for a desktop reason before submitting', (tester) async {
    await _pump(tester);
    await tester.ensureVisible(find.text('不回'));
    await tester.tap(find.text('不回'));
    await tester.pumpAndSettle();
    expect(find.text('我已经处理了'), findsOneWidget);
    expect(find.text('不用管'), findsOneWidget);
    await tester.tap(find.text('取消'));
    await tester.pumpAndSettle();
    expect(find.text('孟浩问周三下午能不能一起评审落地页改版'), findsOneWidget);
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
