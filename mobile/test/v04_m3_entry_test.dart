import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:xuanwu_mobile/app/providers.dart';
import 'package:xuanwu_mobile/contract/app_contract.dart';
import 'package:xuanwu_mobile/data/feed_repository.dart';
import 'package:xuanwu_mobile/data/hub_client.dart';
import 'package:xuanwu_mobile/data/thread_demo_repository.dart';
import 'package:xuanwu_mobile/design/theme.dart';
import 'package:xuanwu_mobile/features/thread/thread_screen.dart';
import 'package:xuanwu_mobile/state/draft_notification.dart';
import 'package:xuanwu_mobile/state/matter_state.dart';
import 'package:xuanwu_mobile/state/share_inbox.dart';

class _FakeDraftClient implements DraftCardClient {
  _FakeDraftClient({this.card, this.approveError});
  final AppCard? card;
  final Object? approveError;
  final approved = <(String, String)>[];

  @override
  Future<AppCard?> fetchCard(String cardId) async => card?.id == cardId ? card : null;

  @override
  Future<void> approveDraft(String cardId, String expectedUpdatedAt) async {
    approved.add((cardId, expectedUpdatedAt));
    if (approveError != null) throw approveError!;
  }
}

class _FakePresenter implements DraftNotificationPresenter {
  final shown = <Map<String, Object?>>[];
  final updated = <Map<String, Object?>>[];

  @override
  Future<void> showDraft({
    required int id,
    required String cardId,
    required String expectedUpdatedAt,
    required String title,
    required String body,
    required String sendLabel,
    required String reviseLabel,
  }) async {
    shown.add({
      'id': id,
      'cardId': cardId,
      'expectedUpdatedAt': expectedUpdatedAt,
      'title': title,
      'body': body,
      'sendLabel': sendLabel,
      'reviseLabel': reviseLabel,
    });
  }

  @override
  Future<void> updateStatus({required int id, required String title, required String body}) async {
    updated.add({'id': id, 'title': title, 'body': body});
  }

  @override
  Future<void> cancel(int id) async {}
}

class _FakeMatterApi implements MatterApi {
  bool corrected = false;
  final corrections = <(int, String, String)>[];

  @override
  Future<List<AppMatterSummary>> listMatters({bool includeClosed = true}) async => [
        const AppMatterSummary(
          id: 42,
          title: '发版进度通知',
          status: 'open',
          originKind: 'im_message',
          updatedAt: '2026-12-06T07:00:00Z',
        ),
      ];

  @override
  Future<AppMatterDetail> readMatter(int id) async => AppMatterDetail(
        summary: const AppMatterSummary(
          id: 42,
          title: '发版进度通知',
          status: 'open',
          originKind: 'im_message',
          updatedAt: '2026-12-06T07:00:00Z',
        ),
        intents: const [],
        drafts: const [],
        events: [
          const AppMatterEvent(
            id: 1,
            kind: 'fact_notice_sent',
            createdAt: '2026-12-06T07:05:00Z',
            payload: {'proposal_id': 'prop-9', 'text': 'v0.4.0 已经部署到 Mac mini。'},
          ),
          const AppMatterEvent(
            id: 3,
            kind: 'owner_progress',
            createdAt: '2026-12-06T07:03:00Z',
            payload: {'text': '在电脑上复查列表断点。'},
          ),
          const AppMatterEvent(
            id: 4,
            kind: 'owner_replied',
            createdAt: '2026-12-06T07:04:00Z',
            payload: {'text': '已答复需要复测。'},
          ),
          if (corrected)
            const AppMatterEvent(
              id: 2,
              kind: 'fact_notice_corrected',
              createdAt: '2026-12-06T07:06:00Z',
              payload: {'proposal_id': 'prop-9'},
            ),
        ],
      );

  @override
  Future<void> amendMatter(int id, String text) async {}

  @override
  Future<void> setMatterStatus(int id, String status, {String reason = ''}) async {}

  @override
  Future<void> voidMatterDraft(int id, String entityType, String entityId, {String reason = ''}) async {}

  @override
  Future<void> correctFactNotice(int id, String proposalId, {String note = ''}) async {
    corrections.add((id, proposalId, note));
    corrected = true;
  }
}

class _AttachmentDemoRepo extends ThreadDemoRepository implements AttachmentRepository {
  _AttachmentDemoRepo() : super(decisionDelay: Duration.zero);
  final uploadedNames = <String>[];

  @override
  Future<AppAttachment> upload(String filePath, String filename) async {
    uploadedNames.add(filename);
    return AppAttachment(id: 'att-1', kind: AttachmentKind.image, name: filename, mime: 'image/png', size: 123);
  }
}

AppCard _replyDraftCard() => const AppCard(
      id: 'inbox:99',
      kind: CardKind.decide,
      tone: CardTone.wait,
      label: '要你定 · 回复',
      intent: 'reply',
      subject: SubjectRef(type: SubjectType.actionProposal, id: 'prop-99'),
      headline: '回复阿杰',
      source: '阿杰 · 钉钉',
      body: '已经修好部署了',
      risk: Risk.high,
      primary: CardAction(label: '发送', decision: Decision.approve),
      secondary: [CardAction(label: '改一下', decision: Decision.requestChanges)],
      updatedAt: '2026-12-06T07:00:00Z',
    );

void main() {
  testWidgets('M3.2 系统分享文字与图片进入主对话输入框与附件队列', (tester) async {
    final repo = _AttachmentDemoRepo();
    addTearDown(repo.dispose);
    final container = ProviderContainer(
      overrides: [feedRepositoryProvider.overrideWithValue(repo)],
    );
    addTearDown(container.dispose);

    await tester.pumpWidget(
      UncontrolledProviderScope(
        container: container,
        child: MaterialApp(
          theme: buildXwTheme(Brightness.dark),
          home: const ThreadScreen(),
        ),
      ),
    );
    await tester.pumpAndSettle();

    container.read(shareInboxProvider.notifier).receive(
          const IncomingShare(
            text: 'https://github.com/example/repo',
            files: [(path: '/tmp/shot.png', name: 'shot.png')],
          ),
        );
    await tester.pumpAndSettle();

    final field = tester.widget<TextField>(find.byType(TextField));
    expect(field.controller?.text, 'https://github.com/example/repo');
    expect(repo.uploadedNames, ['shot.png']);
    // 分享提示显示在输入框上方一行，不弹底部 SnackBar 遮挡输入框正文。
    expect(find.byType(SnackBar), findsNothing);
    final banner = find.byKey(const ValueKey('share-attached-banner'));
    expect(banner, findsOneWidget);
    expect(
      tester.getRect(banner).bottom,
      lessThanOrEqualTo(tester.getRect(find.byType(TextField)).top),
    );
    await tester.tap(find.byTooltip('发送'));
    await tester.pumpAndSettle();
    expect(find.byKey(const ValueKey('share-attached-banner')), findsNothing);
  });

  test('M3.3 后台拉取单卡弹本地通知，一键发送处理 200 与 409 过期冲突', () async {
    final card = _replyDraftCard();
    final presenter = _FakePresenter();
    final okClient = _FakeDraftClient(card: card);
    final service = DraftNotificationService(client: okClient, presenter: presenter);

    final shown = await service.handleDataPush(card.id);
    expect(shown, isTrue);
    expect(presenter.shown, hasLength(1));
    expect(presenter.shown.single['body'], '已经修好部署了');
    expect(presenter.shown.single['sendLabel'], '发送');
    expect(presenter.shown.single['reviseLabel'], '改一下');

    final sentOutcome = await service.handleSendAction(
      cardId: card.id,
      expectedUpdatedAt: card.updatedAt,
      notificationId: 1001,
    );
    expect(sentOutcome, DraftSendOutcome.sent);
    expect(okClient.approved, [(card.id, card.updatedAt)]);
    expect(presenter.updated.last['title'], '✓ 已发送');

    final staleClient = _FakeDraftClient(
      card: card,
      approveError: const HubRequestFailed(409, 'conflict'),
    );
    final staleService = DraftNotificationService(client: staleClient, presenter: presenter);
    final staleOutcome = await staleService.handleSendAction(
      cardId: card.id,
      expectedUpdatedAt: card.updatedAt,
      notificationId: 1001,
    );
    expect(staleOutcome, DraftSendOutcome.staleConflict);
    expect(presenter.updated.last['title'], '草稿已过时，正在重写');
  });

  testWidgets('M3.4 主对话流显示「已代发：原文」并支持点击纠正', (tester) async {
    final repo = DemoFeedRepository(
      page: const FeedPage(items: [], status: AppStatus(waiting: 0, running: 0)),
    );
    final matterApi = _FakeMatterApi();

    await tester.pumpWidget(
      ProviderScope(
        overrides: [
          feedRepositoryProvider.overrideWithValue(repo),
          matterApiProvider.overrideWithValue(matterApi),
        ],
        child: MaterialApp(
          theme: buildXwTheme(Brightness.light),
          home: const ThreadScreen(),
        ),
      ),
    );
    await tester.pumpAndSettle();

    // 不算待办、不进待定胶囊。
    expect(find.byKey(const ValueKey('header-quiet-matters')), findsOneWidget);
    expect(find.byKey(const ValueKey('header-pending-pill')), findsNothing);
    expect(find.text('已代发：v0.4.0 已经部署到 Mac mini。'), findsOneWidget);

    await tester.tap(find.text('纠正'));
    await tester.pumpAndSettle();
    await tester.enterText(find.byType(TextFormField), '这个要我亲自确认');
    await tester.tap(find.text('确定'));
    await tester.pumpAndSettle();

    expect(matterApi.corrections, [(42, 'prop-9', '这个要我亲自确认')]);
    expect(find.text('已纠正'), findsOneWidget);
  });
  for (final brightness in Brightness.values) {
    testWidgets('事项详情显示主人接手进展与回复（$brightness，320px）', (tester) async {
      tester.view.physicalSize = const Size(320, 760);
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.reset);
      final repo = DemoFeedRepository(page: const FeedPage(items: [], status: AppStatus(waiting: 0, running: 0)));
      await tester.pumpWidget(ProviderScope(overrides: [
        feedRepositoryProvider.overrideWithValue(repo),
        matterApiProvider.overrideWithValue(_FakeMatterApi()),
      ], child: MaterialApp(theme: buildXwTheme(brightness), home: const ThreadScreen())));
      await tester.pumpAndSettle();
      await tester.tap(find.byKey(const ValueKey('header-quiet-matters')));
      await tester.pumpAndSettle();
      await tester.tap(find.text('原话与追加要求').first);
      await tester.pumpAndSettle();
      expect(find.text('你在电脑上推进 · 在电脑上复查列表断点。'), findsOneWidget);
      expect(find.text('你已回复 · 已答复需要复测。'), findsOneWidget);
      expect(tester.takeException(), isNull);
    });
  }

}
