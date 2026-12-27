@Tags(['golden'])
library;

import 'dart:convert';
import 'dart:async';
import 'package:xuanwu_mobile/design/widgets.dart';
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:xuanwu_mobile/contract/app_contract.dart';
import 'package:xuanwu_mobile/data/feed_repository.dart';
import 'package:xuanwu_mobile/design/theme.dart';
import 'package:xuanwu_mobile/l10n/l10n.dart';
import 'package:xuanwu_mobile/features/thread/thread_screen.dart';
import 'package:xuanwu_mobile/app/providers.dart';
import 'package:xuanwu_mobile/features/notifications/foreground_notice_banner.dart';
import 'package:xuanwu_mobile/state/foreground_notice.dart';
import 'package:xuanwu_mobile/data/thread_demo_repository.dart';
import 'package:xuanwu_mobile/state/thread_state.dart';
import 'package:xuanwu_mobile/state/voice_state.dart';

import '../fixtures/agent_session_digest_page.dart';
import '../fixtures/countdown_feed.dart';
import '../fixtures/mention_feed.dart';
import '../fixtures/thread_screen_harness.dart';
import 'golden_fonts.dart';

Map<String, dynamic> _fixture(String name) =>
    jsonDecode(File('contract/fixtures/$name.json').readAsStringSync())
        as Map<String, dynamic>;

DemoFeedRepository _replyFeed() {
  final page = _fixture('feed_page');
  final reply = (page['items'] as List).firstWhere(
    (item) => item['id'] == 'f-002',
  )['card'];
  // 旧合同夹具没有稍后；当前 hub 为 inbox 回复同时提供修改、拒绝、稍后。
  (reply['secondary'] as List).add({'label': '稍后', 'decision': 'snooze'});
  reply['source'] = 'Mobile QA · 支付值班群 · 钉钉';
  return DemoFeedRepository(
    page: FeedPage.fromJson(page),
    clock: () => DateTime.utc(2026, 11, 11, 12),
  );
}

class _GroupedSessions extends ThreadDemoRepository {
  _GroupedSessions() : super(clock: () => DateTime.utc(2026, 11, 6, 10));

  @override
  Future<FeedPage> load() async {
    final page = agentSessionDigestPage(withQuestion: false);
    return FeedPage(status: page.status, items: [
      for (final item in page.items.whereType<CardItem>())
        CardItem(id: item.id, at: item.at, card: AppCard.fromJson({
          ...item.card.toJson(), 'source': 'movo-web · fix/login · laptop',
        })),
    ]);
  }
}

/// 32：玄武回复上方的执行摘要——一条折叠、一条展开（含出错的工具）。
class _ToolReplies extends ThreadDemoRepository {
  _ToolReplies() : super(clock: () => DateTime.utc(2026, 11, 30, 3));

  @override
  Future<FeedPage> load() async => FeedPage(status: const AppStatus(waiting: 0, running: 0), items: [
        const MessageItem(id: 'u1', at: '2026-11-30T02:57:00.000Z', speaker: Speaker.user, text: '部署下，更新下'),
        const MessageItem(id: 'r1', at: '2026-11-30T02:57:14.000Z', speaker: Speaker.xuanwu, text: '#1179 已交付，我去部署玄武本机服务。', tools: [
          ToolActivity(id: 'a', name: 'issue_query', label: '1179', state: ToolState.done),
          ToolActivity(id: 'b', name: 'project_list', label: '', state: ToolState.done),
        ]),
        const MessageItem(id: 'u2', at: '2026-11-30T02:57:47.000Z', speaker: Speaker.user, text: '代码都提交推送'),
        const MessageItem(id: 'r2', at: '2026-11-30T02:59:07.000Z', speaker: Speaker.xuanwu, text: '已启动 **#1180**：提交推送并更新 Mac mini 部署。', tools: [
          ToolActivity(id: 'c', name: 'host_shell', label: 'git status --short', state: ToolState.error),
          ToolActivity(id: 'd', name: 'dispatch_start', label: '提交推送玄武本次改动并更新 Mac mini 部署', state: ToolState.done),
        ]),
      ]);
}

// 截图只指定服务能力，不启动手机的音频插件。
class _GoldenVoice extends VoiceController {
  _GoldenVoice(this.status);
  final VoiceStatus status;

  @override
  VoiceState build() => VoiceState(status: status);
}

final _noVoice = voiceControllerProvider.overrideWith(() => _GoldenVoice(const VoiceStatus()));

void main() {
  final cjk = goldenCjkFont();
  setUpAll(() => loadGoldenFonts(cjk));

  for (final brightness in Brightness.values) {
    final theme = brightness == Brightness.dark ? 'night' : 'day';
    testWidgets('对话发送中 ($theme)', (tester) async {
      final reply = Completer<void>();
      await tester.pumpWidget(MaterialApp(theme: buildXwTheme(brightness),
        home: Scaffold(body: Center(child: XwComposer(chat: true, hint: '对玄武说点什么', onSubmit: (_) => reply.future)))));
      await tester.enterText(find.byType(TextField), '你好');
      await tester.tap(find.byTooltip('发送'));
      await tester.pump(const Duration(milliseconds: 150));
      expect(find.byType(CircularProgressIndicator), findsOneWidget);
      await expectLater(find.byType(XwComposer), matchesGoldenFile('goldens/chat-sending-$theme.png'));
      reply.complete();
      await tester.pumpAndSettle();
      expect(find.byType(CircularProgressIndicator), findsNothing);
    }, skip: cjk == null);

    testWidgets('前台新会话提醒 ($theme)', (tester) async {
      tester.view..devicePixelRatio = 1..physicalSize = const Size(320, 640);
      addTearDown(tester.view.reset);
      final repo = _GroupedSessions();
      addTearDown(repo.dispose);
      await tester.pumpWidget(ProviderScope(overrides: [feedRepositoryProvider.overrideWithValue(repo), _noVoice], child: MaterialApp(
        debugShowCheckedModeBanner: false,
        theme: buildXwTheme(brightness),
        home: const ForegroundNoticeBanner(child: ThreadScreen()),
      )));
      final item = (await repo.load()).items.whereType<CardItem>().last;
      final container = ProviderScope.containerOf(tester.element(find.byType(ForegroundNoticeBanner)));
      container.read(foregroundNoticesProvider.notifier).fromFeed(item, null);
      await tester.pumpAndSettle();
      await expectLater(find.byType(MaterialApp),
        matchesGoldenFile('goldens/26-foreground-notice-$theme.png'));
    }, skip: cjk == null);

    for (final asr in [true, false]) {
      final kind = asr ? 'asr' : 'tts';
      testWidgets('只配一种语音服务 ($kind, $theme)', (tester) async {
        await pumpThread(
          tester,
          CountdownFeed(empty: true),
          brightness: brightness,
          size: const Size(420, 844),
          overrides: [
            voiceControllerProvider.overrideWith(() => _GoldenVoice(VoiceStatus(asrEnabled: asr, ttsEnabled: !asr))),
          ],
        );
        await expectLater(find.byType(MaterialApp), matchesGoldenFile('goldens/voice-$kind-$theme.png'));
      }, skip: cjk == null);
    }

    testWidgets('英文待确认计数与倒计时 ($theme)', (tester) async {
      appLanguage.value = 'en-US';
      addTearDown(() => appLanguage.value = 'zh-CN');
      await pumpThread(tester, EnglishCountdownFeed(), brightness: brightness, overrides: [_noVoice]);
      await tester.pump(const Duration(seconds: 1)); // 等首张卡的防连点保护结束。
      await tester.pumpAndSettle();
      await expectLater(find.byType(MaterialApp), matchesGoldenFile('goldens/40-countdown-en-$theme.png'));
    });

    testWidgets('输入框上方的倒计时 ($theme)', (tester) async {
      await pumpThread(tester, CountdownFeed(), brightness: brightness, overrides: [_noVoice]);
      await expectLater(find.byType(MaterialApp), matchesGoldenFile('goldens/40-countdown-$theme.png'));
    }, skip: cjk == null);

    testWidgets('打 @ 点名 ($theme)', (tester) async {
      await pumpThread(tester, MentionFeed(), brightness: brightness, overrides: [_noVoice]);
      await tester.enterText(find.byType(TextField), '让 @');
      await tester.pumpAndSettle();
      await expectLater(find.byType(MaterialApp), matchesGoldenFile('goldens/41-mention-$theme.png'));
      // 去掉光标的闪烁计时，免得截图测试收不了尾。
      await tester.pumpWidget(const SizedBox());
    }, skip: cjk == null);

    testWidgets('同项目会话展开与收起 ($theme)', (tester) async {
      await pumpThread(tester, _GroupedSessions(), brightness: brightness);
      final group = find.byKey(const ValueKey('group:movo-web'));
      final label = find.text('movo-web');
      await expectLater(group, matchesGoldenFile('goldens/26-session-group-folded-$theme.png'));
      await tester.tap(label);
      await tester.pumpAndSettle();
      await expectLater(group, matchesGoldenFile('goldens/26-session-group-expanded-$theme.png'));
      await tester.tap(label);
      await tester.pumpAndSettle();
      expect(find.text('修复登录超时并完成相关回归测试'), findsNothing);
    }, skip: cjk == null);

    for (final state in ['home', 'revise', 'failed']) {
      testWidgets('25 一条流 $state ($theme)', (tester) async {
        final repo = ThreadDemoRepository(
          decisionDelay: Duration.zero,
          clock: () => DateTime(2026, 11, 9, 14, 24),
        );
        await pumpThread(tester, repo, brightness: brightness);
        await tester.pump(const Duration(seconds: 1));
        if (state == 'revise') {
          await shortenDraft(tester);
          expect(find.text('撤销'), findsOneWidget);
        } else if (state == 'failed') {
          repo.inject(ThreadDemoFault.sendFailed);
          await tester.tap(find.text('发到 支付值班群'));
          await tester.pumpAndSettle();
          expect(find.textContaining('没发出去'), findsOneWidget);
        }

        // 新卡或新版草稿先锁一秒，再等按钮的启用动画结束。
        await tester.pump(const Duration(seconds: 1));
        await tester.pumpAndSettle();
        final variant = state == 'home' ? '' : '-$state';
        await expectLater(
          find.byType(MaterialApp),
          matchesGoldenFile('goldens/25-thread$variant-$theme.png'),
        );
      }, skip: cjk == null);
    }

    testWidgets('25 交付卡划走中 ($theme)', (tester) async {
      await pumpThread(
        tester,
        DemoFeedRepository(
          page: FeedPage.fromJson(_fixture('delivered_group_page')),
          clock: () => DateTime.utc(2026, 11, 11, 12),
        ),
        brightness: brightness,
        overrides: [_noVoice],
      );
      final row = find.byKey(const ValueKey('dismiss-delivery-0'));
      final title = find.descendant(of: row, matching: find.text('登录超时已修好'));
      await tester.ensureVisible(row);
      await tester.pumpAndSettle();
      expect(
        find.descendant(of: row, matching: find.textContaining('4 天前')),
        findsOneWidget,
      );
      final before = tester.getCenter(title);
      final drag = await tester.startGesture(tester.getCenter(row));
      await drag.moveBy(const Offset(-24, 0));
      await drag.moveBy(const Offset(-96, 0));
      await tester.pump();
      // 手指还未抬起。快照必须包含横移后的实体卡和露出的操作背景。
      expect(tester.getCenter(title).dx, lessThan(before.dx - 40));
      await expectLater(
        find.byType(MaterialApp),
        matchesGoldenFile('goldens/25-thread-swiping-$theme.png'),
      );
      await drag.cancel();
      await tester.pumpAndSettle();
    }, skip: cjk == null);

    testWidgets('31 对话附件：待发缩略图与发出后的气泡 ($theme)', (tester) async {
      final repo = ThreadDemoRepository(decisionDelay: Duration.zero, clock: () => DateTime(2026, 11, 28, 10, 12));
      await pumpThread(tester, repo, brightness: brightness);
      await tester.tap(find.text('对话'));
      await tester.pumpAndSettle();
      final model = ProviderScope.containerOf(tester.element(find.byType(ThreadScreen))).read(threadControllerProvider);
      model.attachments.add([(path: '/golden/error.log', name: 'error.log'), (path: '/golden/spec.pdf', name: 'spec.pdf'), (path: '/golden/notes.md', name: '会议纪要.md')]);
      await tester.pumpAndSettle();
      await tester.enterText(find.descendant(of: find.byType(XwComposer), matching: find.byType(TextField)), '看看这几个');
      await tester.pumpAndSettle();
      await expectLater(find.byType(MaterialApp), matchesGoldenFile('goldens/31-composer-drafts-$theme.png'));
      await tester.tap(find.byTooltip('发送'));
      await tester.pumpAndSettle();
      model.attachments.add([(path: '/golden/a.png', name: 'a.png'), (path: '/golden/b.png', name: 'b.png')]);
      await tester.pumpAndSettle();
      await tester.tap(find.byTooltip('发送'));
      await tester.pumpAndSettle();
      expect(find.text('spec.pdf'), findsOneWidget);
      await expectLater(find.byType(MaterialApp), matchesGoldenFile('goldens/31-composer-sent-$theme.png'));
    }, skip: cjk == null);

    testWidgets('32 回复上方的执行摘要：折叠与展开 ($theme)', (tester) async {
      await pumpThread(tester, _ToolReplies(), brightness: brightness);
      await tester.tap(find.text('对话'));
      await tester.pumpAndSettle();
      expect(find.text('用了 2 个工具'), findsOneWidget);
      await tester.tap(find.text('用了 2 个工具 · 1 个出错'));
      await tester.pumpAndSettle();
      expect(find.text('dispatch_start'), findsOneWidget);
      await expectLater(find.byType(MaterialApp), matchesGoldenFile('goldens/32-reply-activity-$theme.png'));
    }, skip: cjk == null);

    testWidgets('25 真实回复卡平铺不用原因 ($theme)', (tester) async {
      await pumpThread(tester, _replyFeed(), brightness: brightness);
      await tester.pump(const Duration(seconds: 1));
      await tester.pumpAndSettle();
      expect(find.byTooltip('发到 Mobile QA · 支付值班群'), findsOneWidget);
      expect(find.text('拟回复 → Mobile QA · 支付值班群'), findsOneWidget);
      for (final reason in ['我已处理', '不用回 · 闲聊或分错了', '记成待办', '稍后']) {
        expect(find.text(reason).hitTestable(), findsOneWidget);
      }
      await expectLater(
        find.byType(MaterialApp),
        matchesGoldenFile('goldens/25-thread-reasons-$theme.png'),
      );
    }, skip: cjk == null);
  }
}
