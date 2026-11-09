import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';
import 'package:xuanwu_mobile/app/providers.dart';
import 'package:xuanwu_mobile/contract/app_contract.dart';
import 'package:xuanwu_mobile/data/feed_repository.dart';
import 'package:xuanwu_mobile/design/theme.dart';
import 'package:xuanwu_mobile/features/feed/agent_session_digest.dart';
import 'package:xuanwu_mobile/features/feed/conversation_screen.dart';
import 'package:xuanwu_mobile/features/feed/session_card.dart';
import 'package:xuanwu_mobile/features/feed/swipe_card.dart';
import 'package:xuanwu_mobile/state/agent_session_state.dart';

import 'fixtures/agent_session_digest_page.dart';

class _RecordingRepository extends DemoFeedRepository {
  _RecordingRepository(FeedPage page) : super(page: page);
  final submitted = <({AppCard card, CardDecisionRequest request})>[];
  Completer<void>? firstRequest;
  bool failFirst = false;
  bool removeSeen = false;

  @override
  Future<void> decide(AppCard card, CardDecisionRequest request) async {
    submitted.add((card: card, request: request));
    if (submitted.length == 1) {
      await firstRequest?.future;
      if (failFirst) throw StateError('decision failed');
    }
    if (removeSeen) await super.decide(card, request);
  }
}

Future<void> _pump(
  WidgetTester tester, {
  FeedRepository? repo,
  String? target,
  Brightness brightness = Brightness.dark,
  Size size = const Size(390, 844),
  double textScale = 1,
}) async {
  tester.view
    ..physicalSize = size
    ..devicePixelRatio = 1;
  addTearDown(tester.view.reset);
  final router = GoRouter(
    routes: [
      GoRoute(
        path: '/',
        builder: (_, _) => ConversationScreen(targetCardId: target),
      ),
      GoRoute(
        path: '/session/:id',
        builder: (_, state) =>
            Scaffold(body: Text('会话 ${state.pathParameters['id']}')),
      ),
    ],
  );
  addTearDown(router.dispose);
  await tester.pumpWidget(
    ProviderScope(
      overrides: [
        feedRepositoryProvider.overrideWithValue(
          repo ?? DemoFeedRepository(page: agentSessionDigestPage()),
        ),
        sessionCardClockProvider.overrideWithValue(
          () => DateTime.utc(2026, 11, 6, 9, 14),
        ),
      ],
      child: MaterialApp.router(
        theme: buildXwTheme(brightness),
        routerConfig: router,
        builder: (context, child) => MediaQuery(
          data: MediaQuery.of(context)
              .copyWith(textScaler: TextScaler.linear(textScale)),
          child: child!,
        ),
      ),
    ),
  );
  await tester.pumpAndSettle();
}

Future<void> _expand(WidgetTester tester) async {
  await tester.ensureVisible(find.text('code agent 跑完 2 个会话'));
  await tester.tap(find.text('code agent 跑完 2 个会话'));
  await tester.pumpAndSettle();
}

void main() {
  testWidgets(
    'completed sessions fold at the newest entry; questions remain full cards',
    (tester) async {
      await _pump(tester);
      expect(find.byType(AgentSessionDigest), findsOneWidget);
      expect(find.text('code agent 跑完 2 个会话'), findsOneWidget);
      final toggle = find.byKey(const ValueKey('session-digest-toggle'));
      final read = find.widgetWithText(TextButton, '全部已读');
      expect(tester.getSize(toggle).height, greaterThanOrEqualTo(44));
      expect(tester.getSize(read).height, greaterThanOrEqualTo(44));
      expect(tester.getRect(toggle).overlaps(tester.getRect(read)), isFalse);
      expect(find.text('修复登录超时并完成相关回归测试'), findsNothing);
      expect(find.text('把首页卡片间距对齐设计令牌'), findsNothing);
      expect(find.byType(SessionCard), findsOneWidget);
      expect(
        tester.widget<SessionCard>(find.byType(SessionCard)).card.kind,
        CardKind.decide,
      );
      expect(
        tester.getTopLeft(find.byType(AgentSessionDigest)).dy,
        greaterThan(tester.getTopLeft(find.text('其余工作我继续盯着。')).dy),
      );
      expect(
        tester.getBottomLeft(find.byType(AgentSessionDigest)).dy,
        lessThan(tester.getTopLeft(find.text('有问题的会话仍会单独问你。')).dy),
      );
      await _expand(tester);
      expect(find.text('全部已读'), findsOneWidget);
      final older = find.byKey(const ValueKey('session-row-session-older'));
      final newer = find.byKey(const ValueKey('session-row-session-newer'));
      expect(
        tester.getTopLeft(newer).dy,
        lessThan(tester.getTopLeft(older).dy),
      );
      expect(
        find.descendant(
          of: find.byType(AgentSessionDigest),
          matching: find.text('先不看'),
        ),
        findsNothing,
      );
      expect(find.text('2 分钟前'), findsOneWidget);
      expect(find.text('6 分钟前'), findsOneWidget);
      final project = find.descendant(of: newer, matching: find.text('xuanwu'));
      expect(project, findsOneWidget);
      expect(
        find.descendant(of: older, matching: find.text('movo-web')),
        findsOneWidget,
      );
      expect(find.text('movo-web · fix/login · laptop'), findsNothing);
      final rowWidth = tester
          .getSize(find.descendant(of: newer, matching: find.byType(Row)))
          .width;
      // Short project names keep their natural width; the headline gets the rest.
      expect(tester.getSize(project).width, lessThan(rowWidth / 4));
      expect(
        tester.getSize(find.text('把首页卡片间距对齐设计令牌')).width,
        greaterThan(tester.getSize(project).width),
      );
      await tester.ensureVisible(find.text('code agent 跑完 2 个会话'));
      await tester.tap(find.text('code agent 跑完 2 个会话'));
      await tester.pumpAndSettle();
      expect(older, findsNothing);
      expect(newer, findsNothing);
    },
  );

  testWidgets(
    'long project names and missing-source labels are capped to a quarter of the row',
    (tester) async {
      final json = agentSessionDigestPage(withQuestion: false).toJson();
      final items = (json['items'] as List).cast<Json>();
      final older =
          items.firstWhere((item) => item['id'] == 'session-older')['card']
              as Json;
      final newer =
          items.firstWhere((item) => item['id'] == 'session-newer')['card']
              as Json;
      older['source'] = '非常长的项目名称以便验证省略 · fix/login · laptop';
      newer.remove('source');
      await _pump(
        tester,
        repo: DemoFeedRepository(page: FeedPage.fromJson(json)),
      );
      await _expand(tester);
      for (final entry in {
        'session-older': '非常长的项目名称以便验证省略',
        'session-newer': newer['label'] as String,
      }.entries) {
        final row = find.byKey(ValueKey('session-row-${entry.key}'));
        final project = find.descendant(
          of: row,
          matching: find.text(entry.value),
        );
        expect(project, findsOneWidget);
        final text = tester.widget<Text>(project);
        expect(text.maxLines, 1);
        expect(text.overflow, TextOverflow.ellipsis);
        final rowWidth = tester
            .getSize(find.descendant(of: row, matching: find.byType(Row)))
            .width;
        expect(tester.getSize(project).width, closeTo(rowWidth / 4, 0.01));
      }
      expect(tester.takeException(), isNull);
    },
  );

  testWidgets(
    'tapping an expanded row opens its own session without marking it seen',
    (tester) async {
      final repo = _RecordingRepository(agentSessionDigestPage());
      await _pump(tester, repo: repo);
      await _expand(tester);
      final row = find.byKey(const ValueKey('session-row-session-newer'));
      await tester.ensureVisible(row);
      await tester.tap(row);
      await tester.pumpAndSettle();
      expect(find.text('会话 claude:newer'), findsOneWidget);
      expect(repo.submitted, isEmpty);
    },
  );

  testWidgets(
    'mark all uses each seen decision and version, continues after failure, and blocks duplicate submissions',
    (tester) async {
      final repo = _RecordingRepository(agentSessionDigestPage())
        ..firstRequest = Completer<void>()
        ..failFirst = true;
      await _pump(tester, repo: repo);
      await _expand(tester);
      await tester.ensureVisible(find.text('全部已读'));
      await tester.tap(find.text('全部已读'));
      await tester.pump();
      expect(repo.submitted.length, 1);
      expect(
        tester
            .widget<TextButton>(find.widgetWithText(TextButton, '全部已读'))
            .onPressed,
        isNull,
      );
      await tester.tap(find.text('全部已读'));
      await tester.pump();
      expect(repo.submitted.length, 1);
      repo.firstRequest!.complete();
      await tester.pumpAndSettle();
      expect(repo.submitted.map((s) => s.card.id), [
        'session-newer',
        'session-older',
      ]);
      for (final submission in repo.submitted) {
        expect(
          submission.request.decision,
          submission.card.sessionSeenAction!.decision,
        );
        expect(submission.request.expectedUpdatedAt, submission.card.updatedAt);
      }
      expect(find.byKey(const ValueKey('feed-error')), findsOneWidget);
      expect(
        tester
            .widget<TextButton>(find.widgetWithText(TextButton, '全部已读'))
            .onPressed,
        isNotNull,
      );
      await tester.pump(const Duration(seconds: 6));
    },
  );

  testWidgets('mark all survives SSE removals and leaves the question alone', (
    tester,
  ) async {
    final repo = _RecordingRepository(agentSessionDigestPage())
      ..removeSeen = true;
    await _pump(tester, repo: repo);
    expect(
      find.byKey(const ValueKey('session-row-session-newer')),
      findsNothing,
    );
    await tester.ensureVisible(find.text('全部已读'));
    await tester.tap(find.text('全部已读'));
    await tester.pumpAndSettle();
    expect(repo.submitted.length, 2);
    expect(find.byType(AgentSessionDigest), findsNothing);
    expect(find.byType(SessionCard), findsOneWidget);
    expect(find.text('codex · 在问你'), findsOneWidget);
  });

  testWidgets('waiting keeps the question in its original swipe queue', (
    tester,
  ) async {
    await _pump(tester);
    await tester.tap(find.text('等你 1'));
    await tester.pumpAndSettle();
    expect(find.byType(AgentSessionDigest), findsNothing);
    expect(find.byType(SessionCard), findsOneWidget);
    expect(find.byType(SwipeCard), findsOneWidget);
    expect(find.text('左滑先不看'), findsOneWidget);
    expect(find.text('第 1 件，共 1 件'), findsOneWidget);
  });

  testWidgets('notification target keeps the original completed session card', (
    tester,
  ) async {
    await _pump(tester, target: 'session-older');
    expect(find.byType(AgentSessionDigest), findsNothing);
    expect(find.byType(SessionCard), findsOneWidget);
    expect(find.text('修复登录超时并完成相关回归测试'), findsOneWidget);
    expect(find.text('看会话'), findsOneWidget);
    expect(find.text('先不看'), findsOneWidget);
  });

  for (final brightness in Brightness.values) {
    testWidgets(
      'compact rows fit narrow screens and large text in ${brightness.name}',
      (tester) async {
        await _pump(
          tester,
          brightness: brightness,
          size: const Size(320, 740),
          textScale: 1.5,
          repo: DemoFeedRepository(
            page: agentSessionDigestPage(withQuestion: false),
          ),
        );
        await _expand(tester);
        expect(tester.takeException(), isNull);
        final headline = tester.widget<Text>(find.text('修复登录超时并完成相关回归测试'));
        expect(headline.maxLines, 1);
        expect(headline.overflow, TextOverflow.ellipsis);
        expect(
          tester
              .getSize(find.byKey(const ValueKey('session-row-session-older')))
              .height,
          greaterThanOrEqualTo(44),
        );
      },
    );
  }
}
