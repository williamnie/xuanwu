@Tags(['golden'])
library;

import 'dart:convert';
import 'dart:io';

import 'package:flutter/material.dart';
import 'golden_fonts.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:xuanwu_mobile/app/providers.dart';
import 'package:xuanwu_mobile/contract/app_contract.dart';
import 'package:xuanwu_mobile/data/feed_repository.dart';
import 'package:xuanwu_mobile/design/theme.dart';
import 'package:xuanwu_mobile/design/markdown.dart';
import '../fixtures/markdown_sample.dart';
import '../fixtures/agent_session_digest_page.dart';
import 'package:xuanwu_mobile/design/tokens.g.dart';
import 'package:xuanwu_mobile/features/feed/conversation_screen.dart';
import 'package:xuanwu_mobile/features/feed/swipe_card.dart';
import 'package:xuanwu_mobile/features/pairing/pair_page.dart';
import 'package:xuanwu_mobile/features/me/me_page.dart';
import 'package:xuanwu_mobile/state/settings_state.dart';
import 'package:xuanwu_mobile/features/run/run_page.dart';
import 'package:xuanwu_mobile/contract/run_contract.dart';
import 'package:xuanwu_mobile/data/run_repository.dart';
import 'package:xuanwu_mobile/state/run_state.dart';
import 'package:go_router/go_router.dart';
import 'package:xuanwu_mobile/data/hub_client.dart';
import 'package:xuanwu_mobile/features/approval/approval_sheet.dart';
import 'package:xuanwu_mobile/features/session/agent_session_page.dart';
import 'package:xuanwu_mobile/state/agent_session_state.dart';
import 'package:xuanwu_mobile/state/session_reply_state.dart';
import 'package:xuanwu_mobile/data/agent_session_repository.dart';
import 'package:xuanwu_mobile/contract/agent_session_contract.dart';

class _ReplyFixture extends SessionReplyController {
  _ReplyFixture(super.id, this.fixture);
  final SessionReplyState fixture;
  @override
  SessionReplyState build() => fixture;
}

/// 对照 docs/design/mobile-app/png/01-conversation-{night,day}.png 的截图测试。
///
/// 基线是本工程自己的截图（test/golden/goldens/），设计稿 PNG 是人工对照的参照物；
/// 视觉改动后先和设计稿比对，再 `flutter test --update-goldens --tags golden` 更新基线。
/// 中文字形来自系统 Noto Sans CJK（XUANWU_CJK_FONT 可覆盖路径）；找不到时跳过，避免不同机器出不同图。
FeedPage _fixture() =>
    FeedPage.fromJson(jsonDecode(File('contract/fixtures/feed_page.json').readAsStringSync()) as Map<String, Object?>);

FeedPage _queueFixture() {
  final json = jsonDecode(File('contract/fixtures/feed_page.json').readAsStringSync()) as Map<String, dynamic>;
  final original = (json['items'] as List).firstWhere((item) => item['type'] == 'card' && item['card']['kind'] == 'decide');
  json['items'] = [for (var i = 0; i < 3; i++) {
    ...original as Map<String, dynamic>, 'id': 'queue-$i',
    'card': {...original['card'] as Map<String, dynamic>, 'id': 'queue-$i',
      'secondary': [...original['card']['secondary'] as List, {'label': '稍后', 'decision': 'snooze'}]},
  }];
  json['status']['running'] = 0;
  return FeedPage.fromJson(json);
}

Future<void> _pumpConversation(WidgetTester tester, Brightness brightness, DemoFeedRepository repo, {String? targetCardId}) async {
  tester.view
    ..physicalSize = const Size(390, 844)
    ..devicePixelRatio = 1;
  addTearDown(tester.view.reset);
  await tester.pumpWidget(ProviderScope(
    overrides: [feedRepositoryProvider.overrideWithValue(repo), sessionCardClockProvider.overrideWithValue(() => DateTime.utc(2026,11,6,9,14))],
    child: MaterialApp(theme: buildXwTheme(brightness), debugShowCheckedModeBanner: false, home: ConversationScreen(targetCardId: targetCardId)),
  ));
  await tester.pumpAndSettle();
}

void main() {
  final cjk = goldenCjkFont();

  setUpAll(() => loadGoldenFonts(cjk));

  for (final brightness in Brightness.values) {
    final name = brightness == Brightness.dark ? 'night' : 'day';
    testWidgets('21 Markdown ($name)', (tester) async {
      tester.view
        ..physicalSize = const Size(390, 844)
        ..devicePixelRatio = 1;
      addTearDown(tester.view.reset);
      await tester.pumpWidget(
        MaterialApp(
          theme: buildXwTheme(brightness),
          debugShowCheckedModeBanner: false,
          home: const Scaffold(
            body: SingleChildScrollView(
              child: Padding(
                padding: EdgeInsets.all(XwSpace.gutter),
                child: XwMarkdown(data: markdownExample),
              ),
            ),
          ),
        ),
      );
      await tester.pumpAndSettle();
      await expectLater(
        find.byType(Scaffold),
        matchesGoldenFile('goldens/21-markdown-$name.png'),
      );
    }, skip: cjk == null);
    testWidgets('13 notification permission ($name)', (tester) async {
      tester.view..physicalSize = const Size(390, 844)..devicePixelRatio = 1;
      addTearDown(tester.view.reset);
      await tester.pumpWidget(ProviderScope(child: MaterialApp(theme: buildXwTheme(brightness), home: const MePage())));
      await tester.pumpAndSettle();
      await expectLater(find.byType(MePage), matchesGoldenFile('goldens/13-me-$name.png'));
    }, skip: cjk == null);
    testWidgets('13 me settings: proactive and always-allowed commands ($name)', (tester) async {
      tester.view..physicalSize = const Size(390, 1500)..devicePixelRatio = 1;
      addTearDown(tester.view.reset);
      final settings = AppSettings.fromJson(jsonDecode(File('contract/fixtures/app_settings.json').readAsStringSync()) as Json);
      await tester.pumpWidget(ProviderScope(
        overrides: [appSettingsApiProvider.overrideWithValue(_GoldenSettingsApi(settings))],
        child: MaterialApp(theme: buildXwTheme(brightness), home: const MePage()),
      ));
      await tester.pumpAndSettle();
      await expectLater(find.byType(MePage), matchesGoldenFile('goldens/13-me-settings-$name.png'));
    }, skip: cjk == null);
    testWidgets('15 run and 16 run conversation ($name)', (tester) async {
      tester.view..physicalSize = const Size(390, 844)..devicePixelRatio = 1;
      addTearDown(tester.view.reset);
      final run = RunTimeline.fromJson(jsonDecode(File('contract/fixtures/run_timeline.json').readAsStringSync()) as Json);
      await tester.pumpWidget(ProviderScope(overrides: [runRepositoryProvider.overrideWithValue(DemoRunRepository(timeline: run))], child: MaterialApp(theme: buildXwTheme(brightness), debugShowCheckedModeBanner: false, home: const RunPage(runId: 'demo'))));
      await tester.pumpAndSettle();
      await expectLater(find.byType(RunPage), matchesGoldenFile('goldens/15-run-$name.png'));
      await tester.enterText(find.byType(TextField), '先别改样式，把测试补上');
      await tester.tap(find.byTooltip('发送'));await tester.pumpAndSettle();
      await expectLater(find.byType(MaterialApp), matchesGoldenFile('goldens/16-run-talk-$name.png'));
    }, skip: cjk == null);
    testWidgets('15 closed run ($name)', (tester) async {
      tester.view..physicalSize = const Size(390, 844)..devicePixelRatio = 1;
      addTearDown(tester.view.reset);
      final json = jsonDecode(File('contract/fixtures/run_timeline.json').readAsStringSync()) as Json;
      json['closed'] = true; json['active'] = false;
      for (final entry in json['entries'] as List) {
        if (entry['state'] == 'running') { entry['state'] = 'completed'; entry['summary'] = '已完成'; }
      }
      final run = RunTimeline.fromJson(json);
      await tester.pumpWidget(ProviderScope(overrides: [runRepositoryProvider.overrideWithValue(DemoRunRepository(timeline: run))], child: MaterialApp(theme: buildXwTheme(brightness), debugShowCheckedModeBanner: false, home: const RunPage(runId: 'demo'))));
      await tester.pumpAndSettle();
      expect(find.byTooltip('停下'), findsNothing);
      await expectLater(find.byType(RunPage), matchesGoldenFile('goldens/15-run-closed-$name.png'));
    }, skip: cjk == null);
    testWidgets('01 conversation ($name)', (tester) async {
      await _pumpConversation(tester, brightness, DemoFeedRepository(page: _fixture()));
      await expectLater(find.byType(ConversationScreen), matchesGoldenFile('goldens/01-conversation-$name.png'));
    }, skip: cjk == null);
    testWidgets('self-start assessment card ($name)', (tester) async {
      final card = jsonDecode(File('contract/fixtures/self_start_card.json').readAsStringSync()) as Json;
      final page = FeedPage.fromJson({
        'contract': 'app.v1',
        'status': {'waiting': 1, 'running': 0, 'state_text': ''},
        'items': [{'id': card['id'], 'type': 'card', 'card': card, 'at': card['updated_at']}],
      });
      await _pumpConversation(tester, brightness, DemoFeedRepository(page: page));
      expect(find.textContaining('82'), findsOneWidget);
      await expectLater(find.byType(ConversationScreen), matchesGoldenFile('goldens/self-start-card-$name.png'));
    }, skip: cjk == null);
    testWidgets('19 folded and expanded handoffs ($name)', (tester) async {
      final page = FeedPage.fromJson(jsonDecode(File('contract/fixtures/delivered_group_page.json').readAsStringSync()) as Json);
      await _pumpConversation(tester, brightness, DemoFeedRepository(page: page));
      await expectLater(find.byType(ConversationScreen), matchesGoldenFile('goldens/19-deliveries-folded-$name.png'));
      await tester.tap(find.text('最近交付 2 件'));
      await tester.pumpAndSettle();
      await tester.ensureVisible(find.text('最近交付 2 件'));
      await tester.pumpAndSettle();
      await expectLater(find.byType(ConversationScreen), matchesGoldenFile('goldens/19-deliveries-expanded-$name.png'));
    }, skip: cjk == null);
    testWidgets('02 queue and 03 revision ($name)', (tester) async {
      await _pumpConversation(tester, brightness, DemoFeedRepository(page: _queueFixture()));
      await tester.tap(find.text('等你 3'));
      await tester.pumpAndSettle();
      await expectLater(find.byType(ConversationScreen), matchesGoldenFile('goldens/02-queue-$name.png'));
      for (final direction in [1, -1]) {
        final gesture = await tester.startGesture(tester.getCenter(find.byType(SwipeCard)));
        await gesture.moveBy(Offset(20.0 * direction, 0));
        await gesture.moveBy(Offset(100.0 * direction, 0));
        await tester.pump();
        await expectLater(find.byType(ConversationScreen), matchesGoldenFile('goldens/02-queue-${direction > 0 ? 'right' : 'left'}-$name.png'));
        await gesture.cancel();
        await tester.pumpAndSettle();
      }
      await tester.tap(find.text('改一下'));
      await tester.pumpAndSettle();
      await expectLater(find.byType(ConversationScreen), matchesGoldenFile('goldens/03-revise-$name.png'));
    }, skip: cjk == null);
    testWidgets('03 review rejection ($name)', (tester) async {
      final cards = jsonDecode(File('contract/fixtures/review_cards.json').readAsStringSync()) as List;
      final card = cards.last as Map<String, Object?>;
      final page = FeedPage.fromJson({
        'contract': 'app.v1', 'status': {'waiting': 1, 'running': 0},
        'items': [{'type': 'card', 'id': card['id'], 'at': card['updated_at'], 'card': card}],
      });
      await _pumpConversation(tester, brightness, DemoFeedRepository(page: page));
      await tester.tap(find.text('拒绝'));
      await tester.pumpAndSettle();
      await expectLater(find.byType(ConversationScreen), matchesGoldenFile('goldens/03-review-reject-$name.png'));
    }, skip: cjk == null);
    testWidgets('17 agent permission sheet ($name)', (tester) async {
      tester.view..physicalSize = const Size(390, 844)..devicePixelRatio = 1;
      addTearDown(tester.view.reset);
      final card = jsonDecode(File('contract/fixtures/approval_card.json').readAsStringSync()) as Json;
      final repo = DemoFeedRepository(page: _fixture(), script: [
        FeedUpsert(CardItem(id: card['id'] as String, at: card['updated_at'] as String, card: AppCard.fromJson(card))),
      ]);
      final router = GoRouter(routes: [GoRoute(path: '/', builder: (_, _) => const ConversationScreen())]);
      addTearDown(router.dispose);
      await tester.pumpWidget(ProviderScope(
        overrides: [
          initialConnectionProvider.overrideWithValue(HubConnection(baseUrl: Uri.parse('http://hub.test'), token: 't')),
          feedRepositoryProvider.overrideWithValue(repo),
        ],
        child: MaterialApp.router(theme: buildXwTheme(brightness), debugShowCheckedModeBanner: false, routerConfig: router,
          builder: (context, child) => ApprovalGate(router: router, child: child!)),
      ));
      await tester.pumpAndSettle();
      expect(find.byType(ApprovalSheet), findsOneWidget);
      await expectLater(find.byType(MaterialApp), matchesGoldenFile('goldens/17-approval-$name.png'));
    }, skip: cjk == null);
    testWidgets('18 desktop agent session ($name)', (tester) async {
      tester.view..physicalSize = const Size(390, 844)..devicePixelRatio = 1;
      addTearDown(tester.view.reset);
      final session = AgentSession.fromJson(jsonDecode(File('contract/fixtures/agent_session.json').readAsStringSync()) as Json);
      await tester.pumpWidget(ProviderScope(
        overrides: [agentSessionRepositoryProvider.overrideWithValue(DemoAgentSessionRepository(session: session))],
        child: MaterialApp(theme: buildXwTheme(brightness), debugShowCheckedModeBanner: false, home: AgentSessionPage(sessionId: session.id)),
      ));
      await tester.pumpAndSettle();
      await expectLater(find.byType(AgentSessionPage), matchesGoldenFile('goldens/18-session-$name.png'));
    }, skip: cjk == null);
    for (final phase in ['ready', 'queued', 'running', 'approval', 'failed', 'offline']) {
      testWidgets('22 session reply $phase ($name)', (tester) async {
        tester.view..physicalSize = const Size(390,844)..devicePixelRatio = 1;
        addTearDown(tester.view.reset);
        final original = jsonDecode(File('contract/fixtures/agent_session.json').readAsStringSync()) as Json;
        final session = AgentSession.fromJson({...original, 'id': 'codex:reply-demo', 'agent': 'codex', 'resume_command': 'codex resume reply-demo',
          'turns': [{'seq': 1, 'at': '2026-11-07T00:00:00Z', 'user': '先修一下会话页', 'assistant': '输入框已经修好，手机上可以接着说了。'}],
          'messages': [], 'continuation': {'can_reply': ['ready','failed'].contains(phase), 'delivery': 'resume', if (phase == 'offline') 'reason': '会话所在机器离线，请上线后再发', if (!['ready','failed','offline'].contains(phase)) 'reason': '上一条消息仍在处理'},
        });
        final status = switch (phase) {'queued' => 'sending', 'approval' => 'waiting_approval', _ => phase};
        final reason = switch (phase) {'queued' => '电脑上正在运行，结束后自动发送', 'approval' => '请在电脑上处理这次授权', 'failed' => '电脑上的 Codex 正占用这段会话。请在电脑上关闭这段会话，再回到这里发送。', _ => null};
        final state = SessionReplyState(draft: ['ready','offline'].contains(phase) ? '接着补一个边界测试' : '', messages: ['ready','offline'].contains(phase) ? [] : [
          LocalSessionMessage(clientId: 'app-example', text: '接着补一个边界测试', at: '2026-11-07T00:00:00Z', receipt: SessionMessage(messageId: 'server-example', clientMessageId: 'app-example', status: status, reason: reason, createdAt: '2026-11-07T00:00:00Z', updatedAt: '2026-11-07T00:00:00Z')),
        ]);
        await tester.pumpWidget(ProviderScope(overrides: [
          agentSessionRepositoryProvider.overrideWithValue(DemoAgentSessionRepository(session: session)),
          sessionReplyProvider(session.id).overrideWith(() => _ReplyFixture(session.id, state)),
        ], child: MaterialApp(theme: buildXwTheme(brightness), debugShowCheckedModeBanner: false, home: AgentSessionPage(sessionId: session.id))));
        await tester.pumpAndSettle();
        await expectLater(find.byType(AgentSessionPage), matchesGoldenFile('goldens/22-session-$phase-$name.png'));
      }, skip: cjk == null);
    }
    testWidgets('18 desktop agent session card ($name)', (tester) async {
      final card = jsonDecode(File('contract/fixtures/agent_session_card.json').readAsStringSync()) as Json;
      final page = FeedPage.fromJson({'contract': 'app.v1', 'status': {'waiting': 0, 'running': 0},
        'items': [{'type': 'card', 'id': card['id'], 'at': card['updated_at'], 'card': card}]});
      await _pumpConversation(tester, brightness, DemoFeedRepository(page: page), targetCardId: card['id'] as String);
      await expectLater(find.byType(ConversationScreen), matchesGoldenFile('goldens/18-session-card-$name.png'));
    }, skip: cjk == null);
    testWidgets('23 folded and expanded session digest ($name)', (tester) async {
      await _pumpConversation(tester, brightness, DemoFeedRepository(page: agentSessionDigestPage()));
      await expectLater(find.byType(ConversationScreen), matchesGoldenFile('goldens/23-session-digest-folded-$name.png'));
      await tester.tap(find.text('2 个会话已完成'));
      await tester.pumpAndSettle();
      await expectLater(find.byType(ConversationScreen), matchesGoldenFile('goldens/23-session-digest-expanded-$name.png'));
    }, skip: cjk == null);
    testWidgets('24 unread brief folded and expanded ($name)', (tester) async {
      final json = jsonDecode(File('contract/fixtures/brief_page.json').readAsStringSync()) as Json;
      final item = (json['items'] as List).single as Json;
      // Stable local wall time across machines with different time zones.
      item['at'] = DateTime(2026, 11, 9, 8, 30).toUtc().toIso8601String();
      await _pumpConversation(tester, brightness, DemoFeedRepository(page: FeedPage.fromJson(json)));
      await expectLater(find.byType(ConversationScreen), matchesGoldenFile('goldens/24-brief-folded-$name.png'));
      await tester.tap(find.text('展开全文'));
      await tester.pumpAndSettle();
      await expectLater(find.byType(ConversationScreen), matchesGoldenFile('goldens/24-brief-expanded-$name.png'));
    }, skip: cjk == null);
    testWidgets('20 session question card and its waiting queue ($name)', (tester) async {
      final card = jsonDecode(File('contract/fixtures/agent_session_question_card.json').readAsStringSync()) as Json;
      final page = FeedPage.fromJson({'contract': 'app.v1', 'status': {'waiting': 1, 'running': 0},
        'items': [{'type': 'card', 'id': card['id'], 'at': card['updated_at'], 'card': card}]});
      await _pumpConversation(tester, brightness, DemoFeedRepository(page: page));
      await expectLater(find.byType(ConversationScreen), matchesGoldenFile('goldens/20-session-question-$name.png'));
      await tester.tap(find.text('等你 1'));
      await tester.pumpAndSettle();
      await expectLater(find.byType(ConversationScreen), matchesGoldenFile('goldens/20-session-question-queue-$name.png'));
    }, skip: cjk == null);
    testWidgets('07 pairing ($name)', (tester) async {
      tester.view..physicalSize = const Size(390, 844)..devicePixelRatio = 1;
      addTearDown(tester.view.reset);
      await tester.pumpWidget(ProviderScope(child: MaterialApp(theme: buildXwTheme(brightness),
        debugShowCheckedModeBanner: false, home: PairPage(scannerBuilder: (_) => Center(child: Text('相机预览', style: xwText(XwText.sub)))))));
      await tester.pumpAndSettle();
      await expectLater(find.byType(PairPage), matchesGoldenFile('goldens/07-pair-$name.png'));
    }, skip: cjk == null);
  }
}

class _GoldenSettingsApi implements AppSettingsApi {
  _GoldenSettingsApi(this.settings);
  final AppSettings settings;
  @override
  Future<AppSettings> load() async => settings;
  @override
  Future<AppSettings> updateProactive(Json patch) async => settings;
  @override
  Future<AppSettings> revokeProgram(String program) async => settings;
  @override
  Future<AppSettings> updateSessionNotify(SessionNotify mode) async => settings;
  @override
  Future<AppSettings> updateAssistantName(String name) async => settings;
}
