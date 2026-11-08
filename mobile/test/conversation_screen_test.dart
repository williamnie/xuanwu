import 'dart:convert';
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:xuanwu_mobile/app/providers.dart';
import 'package:xuanwu_mobile/contract/app_contract.dart';
import 'package:xuanwu_mobile/data/feed_repository.dart';
import 'package:xuanwu_mobile/data/hub_client.dart';
import 'package:xuanwu_mobile/design/theme.dart';
import 'package:xuanwu_mobile/features/feed/conversation_screen.dart';
import 'package:xuanwu_mobile/features/feed/card_view.dart';
import 'package:xuanwu_mobile/features/feed/swipe_card.dart';

FeedPage _fixture() =>
    FeedPage.fromJson(jsonDecode(File('contract/fixtures/feed_page.json').readAsStringSync()) as Map<String, Object?>);

class _RecordingRepository extends DemoFeedRepository {
  _RecordingRepository(FeedPage page) : super(page: page);
  CardDecisionRequest? submitted;
  @override
  Future<void> decide(AppCard card, CardDecisionRequest request) async { submitted = request; }
}

class _FlakyRepository extends DemoFeedRepository {
  _FlakyRepository(FeedPage page) : super(page: page);
  int loads = 0;
  @override
  Future<FeedPage> load() async {
    if (++loads == 1) throw HubRequestFailed.fromResponse(503, '{"code":"core_timeout","message":"runner core timed out"}');
    return super.load();
  }
}

class _FailingDecisionRepository extends _RecordingRepository {
  _FailingDecisionRepository(super.page);
  @override
  Future<void> decide(AppCard card, CardDecisionRequest request) async {
    submitted = request;
    throw StateError('decision failed');
  }
}

Future<void> _pump(WidgetTester tester, {FeedRepository? repo}) async {
  tester.view
    ..physicalSize = const Size(390, 844)
    ..devicePixelRatio = 1;
  addTearDown(tester.view.reset);
  await tester.pumpWidget(ProviderScope(
    overrides: [feedRepositoryProvider.overrideWithValue(repo ?? DemoFeedRepository(page: _fixture()))],
    child: MaterialApp(theme: buildXwTheme(Brightness.dark), home: const ConversationScreen()),
  ));
  await tester.pumpAndSettle();
}

void main() {
  testWidgets('question session only offers left swipe to mark seen; right swipe never decides or navigates', (tester) async {
    final card = jsonDecode(File('contract/fixtures/agent_session_question_card.json').readAsStringSync()) as Json;
    final repo = _RecordingRepository(FeedPage.fromJson({
      'contract': 'app.v1', 'status': {'waiting': 1, 'running': 0},
      'items': [{'type': 'card', 'id': card['id'], 'at': card['updated_at'], 'card': card}],
    }));
    await _pump(tester, repo: repo);
    await tester.tap(find.text('等你 1'));
    await tester.pumpAndSettle();
    expect(find.text('左滑先不看'), findsOneWidget);
    expect(find.textContaining('右滑'), findsNothing);
    await tester.timedDrag(find.byType(CardView), const Offset(180, 0), const Duration(seconds: 1));
    await tester.pumpAndSettle();
    expect(repo.submitted, isNull);
    expect(tester.takeException(), isNull);
    expect(tester.widget<SwipeCard>(find.byType(SwipeCard)).reject?.decision, Decision.approve);
    await tester.timedDrag(find.byType(CardView), const Offset(-180, 0), const Duration(seconds: 1));
    await tester.pumpAndSettle();
    expect(repo.submitted?.decision, Decision.approve);
    expect(repo.submitted?.reason, isNull);
    expect(find.text('不用管'), findsNothing);
    await tester.pump(const Duration(seconds: 6));
    await tester.pumpAndSettle();
  });
  testWidgets('waiting swipe cancellation and request failure restore the visible card', (tester) async {
    final repo = _FailingDecisionRepository(_fixture());
    await _pump(tester, repo: repo);
    expect(find.byType(SwipeCard), findsNothing);
    await tester.tap(find.text('等你 3'));
    await tester.pumpAndSettle();
    final origin = tester.getTopLeft(find.byType(CardView));
    await tester.timedDrag(find.byType(CardView), const Offset(-180, 0), const Duration(seconds: 1));
    await tester.pumpAndSettle();
    expect(find.text('不用管'), findsOneWidget);
    expect(tester.getTopLeft(find.byType(CardView)), origin);
    expect(repo.submitted, isNull);
    await tester.tap(find.text('取消'));
    await tester.pumpAndSettle();
    expect(tester.getTopLeft(find.byType(CardView)), origin);
    await tester.timedDrag(find.byType(CardView), const Offset(180, 0), const Duration(seconds: 1));
    await tester.pumpAndSettle();
    expect(repo.submitted?.decision, Decision.approve);
    // The error line reduces the list height; horizontal position is restored.
    expect(tester.getTopLeft(find.byType(CardView)).dx, origin.dx);
    expect(find.byKey(const ValueKey('feed-error')), findsOneWidget);
    await tester.pump(const Duration(seconds: 6));
  });

  testWidgets('waiting vertical scroll does not decide and card buttons remain clickable', (tester) async {
    final repo = _RecordingRepository(_fixture());
    await _pump(tester, repo: repo);
    await tester.tap(find.text('等你 3'));
    await tester.pumpAndSettle();
    await tester.drag(find.byType(CardView), const Offset(0, 120));
    await tester.pumpAndSettle();
    expect(repo.submitted, isNull);
    await tester.ensureVisible(find.text('发送'));
    await tester.tap(find.text('发送'));
    await tester.pumpAndSettle();
    expect(repo.submitted?.decision, Decision.approve);
  });

  testWidgets('a busy hub shows one short line, then the feed retries and recovers by itself', (tester) async {
    final page = _fixture();
    final repo = _FlakyRepository(page);
    await _pump(tester, repo: repo);
    expect(find.byKey(const ValueKey('feed-error')), findsOneWidget);
    expect(find.text('玄武暂时忙不过来，稍后会自动重试'), findsOneWidget);
    expect(find.textContaining('core_timeout'), findsNothing);
    await tester.pump(const Duration(seconds: 2));
    await tester.pumpAndSettle();
    expect(repo.loads, 2);
    expect(find.byKey(const ValueKey('feed-error')), findsNothing);
    expect(find.text(page.items.whereType<CardItem>().first.card.headline), findsOneWidget);
  });

  testWidgets('notification target opens only its card after loading', (tester) async {
    final page = _fixture();
    final cards = page.items.whereType<CardItem>().toList();
    tester.view..physicalSize = const Size(390, 844)..devicePixelRatio = 1;
    addTearDown(tester.view.reset);
    await tester.pumpWidget(ProviderScope(
      overrides: [feedRepositoryProvider.overrideWithValue(DemoFeedRepository(page: page))],
      child: MaterialApp(theme: buildXwTheme(Brightness.dark), home: ConversationScreen(targetCardId: cards.last.card.id)),
    ));
    await tester.pumpAndSettle();
    expect(find.text(cards.last.card.headline), findsOneWidget);
    expect(find.text(cards.first.card.headline), findsNothing);
    expect(find.text('查看全部对话'), findsOneWidget);
  });
  for (final kind in ['decision', 'risk_acceptance']) {
    testWidgets('$kind rejection collects written feedback, never Inbox reasons', (tester) async {
      final fixtures = (jsonDecode(File('contract/fixtures/review_cards.json').readAsStringSync()) as List).cast<Map<String, Object?>>();
      final card = AppCard.fromJson(fixtures.firstWhere((json) => json['review_kind'] == kind));
      final repo = _RecordingRepository(FeedPage.fromJson({
        'contract': 'app.v1', 'status': {'waiting': 1, 'running': 0},
        'items': [{'type': 'card', 'id': card.id, 'at': card.updatedAt, 'card': card.toJson()}],
      }));
      await _pump(tester, repo: repo);
      await tester.tap(find.text('拒绝'));
      await tester.pumpAndSettle();
      expect(find.text('我已经处理了'), findsNothing);
      expect(find.text('不用管'), findsNothing);
      expect(find.textContaining('拒绝意见：'), findsOneWidget);
      expect(find.text('为什么拒绝？写一句意见'), findsOneWidget);
      expect(repo.submitted, isNull);
      await tester.tap(find.byTooltip('取消拒绝'));
      await tester.pumpAndSettle();
      expect(find.textContaining('拒绝意见：'), findsNothing);
      expect(repo.submitted, isNull);
      await tester.tap(find.text('拒绝'));
      await tester.pumpAndSettle();
      await tester.enterText(find.byType(TextField), '缺少验证证据，请先补齐');
      await tester.pump();
      await tester.tap(find.byTooltip('发送'));
      await tester.pumpAndSettle();
      expect(repo.submitted?.decision, Decision.reject);
      expect(repo.submitted?.instruction, '缺少验证证据，请先补齐');
      expect(repo.submitted?.reason, isNull);
      expect(find.textContaining('拒绝意见：'), findsNothing);
    });
  }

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
