import 'dart:convert';
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';
import 'package:xuanwu_mobile/app/providers.dart';
import 'package:xuanwu_mobile/contract/app_contract.dart';
import 'package:xuanwu_mobile/data/feed_repository.dart';
import 'package:xuanwu_mobile/design/theme.dart';
import 'package:xuanwu_mobile/features/feed/conversation_screen.dart';
import 'package:xuanwu_mobile/features/feed/delivered_group.dart';

FeedPage _page() => FeedPage.fromJson(
  jsonDecode(
    File('contract/fixtures/delivered_group_page.json').readAsStringSync(),
  ) as Json,
);

Future<void> _pump(WidgetTester tester, {String? target}) async {
  tester.view
    ..physicalSize = const Size(390, 844)
    ..devicePixelRatio = 1;
  addTearDown(tester.view.reset);
  final router = GoRouter(
    routes: [
      GoRoute(
        path: '/',
        builder: (_, _) => ConversationScreen(targetCardId: target),
      ),
      GoRoute(
        path: '/run/:id',
        builder: (_, state) =>
            Scaffold(body: Text('运行 ${state.pathParameters['id']}')),
      ),
    ],
  );
  addTearDown(router.dispose);
  await tester.pumpWidget(
    ProviderScope(
      overrides: [
        feedRepositoryProvider.overrideWithValue(
          DemoFeedRepository(page: _page()),
        ),
      ],
      child: MaterialApp.router(
        theme: buildXwTheme(Brightness.dark),
        routerConfig: router,
      ),
    ),
  );
  await tester.pumpAndSettle();
}

void main() {
  testWidgets(
    'handoffs fold at newest time, session cards remain separate; expands and collapses in place',
    (tester) async {
      await _pump(tester);
      expect(find.text('最近交付 2 件'), findsOneWidget);
      expect(find.text('登录超时已修好'), findsNothing);
      expect(find.text('头像闪退已修好'), findsNothing);
      final session = _page().items.whereType<CardItem>().last.card;
      expect(find.text(session.headline), findsOneWidget);
      expect(
        tester.getTopLeft(find.byType(DeliveredGroup)).dy,
        greaterThan(tester.getTopLeft(find.text('其余工作我继续盯着。')).dy),
      );
      await tester.tap(find.text('最近交付 2 件'));
      await tester.pumpAndSettle();
      expect(find.text('登录超时已修好'), findsOneWidget);
      expect(find.text('头像闪退已修好'), findsOneWidget);
      await tester.ensureVisible(find.text('最近交付 2 件'));
      await tester.pumpAndSettle();
      await tester.tap(find.text('最近交付 2 件'));
      await tester.pumpAndSettle();
      expect(find.text('登录超时已修好'), findsNothing);
      expect(find.text('头像闪退已修好'), findsNothing);
    },
  );

  testWidgets('expanded delivery opens its own run', (tester) async {
    await _pump(tester);
    await tester.tap(find.text('最近交付 2 件'));
    await tester.pumpAndSettle();
    final link = find.text('进去看 codex 在干嘛').first;
    await tester.ensureVisible(link);
    await tester.pumpAndSettle();
    await tester.tap(link);
    await tester.pumpAndSettle();
    expect(find.text('运行 delivery-run-1'), findsOneWidget);
  });

  testWidgets('notification target bypasses delivery folding', (tester) async {
    await _pump(tester, target: 'delivery-0');
    expect(find.byType(DeliveredGroup), findsNothing);
    expect(find.text('登录超时已修好'), findsOneWidget);
    expect(find.text('头像闪退已修好'), findsNothing);
  });
}
