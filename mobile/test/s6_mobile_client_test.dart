import 'dart:async';
import 'dart:convert';

import 'package:flutter/widgets.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:xuanwu_mobile/app/providers.dart';
import 'package:xuanwu_mobile/contract/app_contract.dart';
import 'package:xuanwu_mobile/data/feed_repository.dart';
import 'package:xuanwu_mobile/data/hub_client.dart';
import 'package:xuanwu_mobile/data/owner_todo_repository.dart';
import 'package:xuanwu_mobile/data/s6_subject_repository.dart';
import 'package:xuanwu_mobile/data/thread_decision_guard.dart';
import 'package:xuanwu_mobile/features/thread/thread_screen.dart';
import 'package:xuanwu_mobile/l10n/l10n.dart';
import 'package:xuanwu_mobile/state/assistant_name.dart';
import 'package:xuanwu_mobile/state/feed_state.dart';
import 'package:xuanwu_mobile/state/owner_todo_state.dart';
import 'package:xuanwu_mobile/state/s6_subject_state.dart';
import 'package:xuanwu_mobile/state/thread_state.dart';
import 'package:xuanwu_mobile/state/voice_state.dart';

import 'fixtures/thread_screen_harness.dart';

class _FixedName extends AssistantNameController {
  @override
  String build() => '小武';
}

class _ConflictFeedRepo extends DemoFeedRepository implements FeedConnectivity {
  _ConflictFeedRepo(this._initial, this._afterConflict) : super(page: _initial);
  final FeedPage _initial;
  final FeedPage _afterConflict;
  @override
  final ValueNotifier<bool> online = ValueNotifier(true);
  int decideCalls = 0;
  int inspectCalls = 0;
  bool conflicted = false;

  @override
  Future<FeedPage> load() async => conflicted ? _afterConflict : _initial;

  @override
  Future<FeedPage> inspect() async {
    inspectCalls++;
    return conflicted ? _afterConflict : _initial;
  }

  @override
  Future<void> decide(AppCard card, CardDecisionRequest request) async {
    decideCalls++;
    conflicted = true;
    throw HubRequestFailed(409, '这件事已在其他设备处理过了');
  }
}

AppCard _decisionCard({
  required String id,
  required String headline,
  required String updatedAt,
  String? decisionId,
  String? evidenceSummary,
  String? intent,
  SubjectType subjectType = SubjectType.actionProposal,
  String subjectId = 'A1',
}) => AppCard(
  id: id,
  kind: CardKind.decide,
  tone: CardTone.wait,
  label: '要你定',
  intent: intent,
  subject: SubjectRef(type: subjectType, id: subjectId),
  headline: headline,
  body: '确认动作内容',
  decisionId: decisionId,
  evidenceSummary: evidenceSummary,
  risk: Risk.high,
  primary: const CardAction(label: '同意', decision: Decision.approve),
  secondary: const [CardAction(label: '不做', decision: Decision.reject)],
  updatedAt: updatedAt,
);

const _session = 'session:1111111111111111111111111111111111111111111111111111111111111111';
const _notice = 'agent_session:$_session';
const _key = 'card:$_notice';
const _version = '2222222222222222222222222222222222222222222222222222222222222222';
const _priorVersion = '3333333333333333333333333333333333333333333333333333333333333333';

AppCard _askingSessionCard({
  String id = _notice,
  String subjectId = _session,
  String headline = '要不要顺便跑回归测试？',
  bool approval = false,
}) => AppCard(
  id: id,
  kind: CardKind.decide,
  tone: CardTone.wait,
  decisionId: 'D-session',
  label: approval ? '会话授权' : 'codex · 在问你',
  intent: approval ? 'session_approval' : null,
  subject: SubjectRef(type: SubjectType.agentSession, id: subjectId),
  headline: headline,
  body: approval ? '允许执行 git push' : '我修完了，需要继续跑全部测试吗？',
  source: 'xuanwu · main · mac',
  risk: approval ? Risk.high : Risk.low,
  primary: approval ? const CardAction(label: '仅本次允许', decision: Decision.approve) : null,
  primaryNavigation: approval ? null : const CardNavigation(label: '看会话'),
  secondary: approval
      ? const [CardAction(label: '拒绝', decision: Decision.reject)]
      : const [CardAction(label: '先不看', decision: Decision.approve)],
  updatedAt: '2026-12-31T10:00:00Z',
);

HubClient _mockHub(Future<http.Response> Function(http.Request) handler) => HubClient(
  HubConnection(baseUrl: Uri.parse('https://hub.test'), token: 'fixture'),
  client: MockClient(handler),
);

http.Response _jsonRes(Object data, [int status = 200]) =>
    http.Response.bytes(utf8.encode(jsonEncode(data)), status);

void main() {
  test('S6SubjectRepository 与 S6SubjectActions 覆盖未知回执、会话纠正、离线保护和掉包恢复', () async {
    final posts = <Json>[];
    var failFirstAck = true;
    final client = _mockHub((request) async {
      if (request.method == 'GET') {
        final view = request.url.queryParameters['view'];
        if (request.url.path == '/api/app/subjects' && view == 'unknownActions') {
          return _jsonRes({
            'rows': [
              {
                'subjectKey': 'action:A108',
                'version': 'v1',
                'ref': 'A108',
                'title': '发群消息确认上线时间',
                'at': 1767175200000,
                'disposition': 'open',
                'matterId': 'M1',
                'decisionId': 'D1',
                'basisVersion': 'B1',
                'evidenceSummary': '已发出请求，等待平台回执',
              },
            ],
          });
        }
        if (request.url.path == '/api/app/subjects' && view == 'sessionCorrections') {
          return _jsonRes({
            'rows': [
              {
                'subjectKey': _key,
                'version': _version,
                'reason': 'delegate',
                'todoId': 42,
                'title': '修登录超时',
                'at': 1767175200000,
              },
            ],
          });
        }
        if (request.url.path == '/api/app/subject-receipt') {
          return _jsonRes({}, 404);
        }
      }
      final body = jsonDecode(utf8.decode(request.bodyBytes)) as Json;
      posts.add(body);
      if (body['op'] == 'ackUnknown' && failFirstAck) {
        failFirstAck = false;
        throw TimeoutException('timeout');
      }
      final state = body['op'] == 'closeUnreceived' ? 'rejected' : 'applied';
      return _jsonRes({
        'requestId': body['requestId'],
        'subjectKey': body['subjectKey'],
        'state': state,
      });
    });
    addTearDown(client.close);

    final repo = S6SubjectRepository(client);
    final unknown = await repo.unknownActions();
    expect(unknown, hasLength(1));
    expect(unknown.single.subjectKey, 'action:A108');
    expect(unknown.single.disposition, UnknownActionDisposition.open);
    expect(unknown.single.evidenceSummary, '已发出请求，等待平台回执');

    final corrections = await repo.sessionCorrections();
    expect(corrections, hasLength(1));
    expect(corrections.single.reason, SessionCorrectionReason.delegate);
    expect(corrections.single.todoId, 42);

    final guard = ThreadDecisionGuard.forReviews(DemoFeedRepository());
    var isOnline = false;
    final actions = S6SubjectActions(repo, guard, online: () => isOnline);
    await expectLater(
      actions.ackUnknown('action:A108', 'v1', UnknownActionDisposition.folded),
      throwsA(isA<HubRequestFailed>()),
    );
    expect(await guard.restore(), isEmpty);

    isOnline = true;
    await expectLater(
      actions.ackUnknown('action:A108', 'v1', UnknownActionDisposition.folded),
      throwsA(isA<TimeoutException>()),
    );
    final reservedId = await actions.pending('action:A108');
    expect(reservedId, isNotNull);
    await expectLater(actions.lookup('action:A108'), throwsA(isA<MissingSubjectReceipt>()));
    expect(await actions.lookup('action:A108', closeId: reservedId), isFalse);
    expect(await guard.restore(), isEmpty);

    expect(await actions.ackUnknown('action:A108', 'v1', UnknownActionDisposition.handled), isTrue);
    expect(posts.last['op'], 'ackUnknown');
    expect(posts.last['reason'], 'handled');

    expect(await actions.correctSession(_key, _version, SessionCorrectionReason.notMine), isTrue);
    expect(posts.last['op'], 'correctSession');
    expect(posts.last['reason'], 'notMine');

    // 只有普通可关闭 Agent 会话可纠正，正式审批不可纠正。
    expect(canCorrectSessionCard(_askingSessionCard()), isTrue);
    expect(canCorrectSessionCard(_askingSessionCard(approval: true)), isFalse);
    expect(canCorrectSessionCard(_decisionCard(id: 'A1', headline: '审批', updatedAt: '2026-12-31T10:00:00Z')), isFalse);
    expect(
      canCorrectSessionCard(_askingSessionCard(id: 'card:approval:99')),
      isFalse,
    );
  });

  test('R21 顶层决定和摘要优先，旧字段仍可读，空值不会把不同审批合为一张', () {
    final data = _decisionCard(id: 'A1', headline: '审批', updatedAt: '2026-12-31T10:00:00Z').toJson();
    final legacy = {
      ...data,
      'facts': [
        {'key': 'decision_id', 'label': '决定', 'value': '旧编号'},
        {'key': 'evidenceSummary', 'label': '依据', 'value': '旧摘要'},
      ],
    };
    final old = AppCard.fromJson(legacy);
    expect(cardDecisionId(old), '旧编号');
    expect(cardEvidenceSummary(old), '旧摘要');
    final current = AppCard.fromJson({...legacy, 'decisionId': ' A1 ', 'evidenceSummary': ' 新摘要 '});
    expect(cardDecisionId(current), 'A1');
    expect(cardEvidenceSummary(current), '新摘要');
    expect(cardDecisionId(AppCard.fromJson({...data, 'decisionId': ' '})), isNull);
  });

  test('R32 只有绑定到待决定卡的普通会话提醒才显示纠正，完成、失败和旧式已读卡不提供误操作', () {
    final original = _askingSessionCard().toJson();
    for (final patch in [
      {'kind': 'delivered', 'tone': 'done'},
      {'kind': 'delivered', 'tone': 'problem'},
      {'intent': 'confirm'},
      {'id': 'agent_session:codex:older'},
    ]) {
      expect(canCorrectSessionCard(AppCard.fromJson({...original, ...patch})), isFalse);
    }
  });

  testWidgets('R21：同 decisionId 去重保留新版、展示依据摘要，409 冲突自动刷新且不出现重试发送', (tester) async {
    final older = _decisionCard(
      id: 'A10-old',
      headline: '旧版发布确认',
      updatedAt: '2026-12-31T10:00:00Z',
      decisionId: 'DEC-100',
    );
    final newer = _decisionCard(
      id: 'A10-new',
      headline: '新版发布确认',
      updatedAt: '2026-12-31T10:05:00Z',
      decisionId: 'DEC-100',
      evidenceSummary: '已核对 staging 版本 2.3.1 与变更清单',
    );
    final initial = FeedPage(
      items: [
        CardItem(id: 'i1', at: older.updatedAt, card: older),
        CardItem(id: 'i2', at: newer.updatedAt, card: newer),
      ],
      status: const AppStatus(waiting: 1, running: 0),
    );
    const resolved = FeedPage(items: [], status: AppStatus(waiting: 0, running: 0));
    final repo = _ConflictFeedRepo(initial, resolved);

    await pumpThread(
      tester,
      repo,
      overrides: [voiceControllerProvider.overrideWith(SilentVoice.new)],
    );
    final container = ProviderScope.containerOf(tester.element(find.byType(ThreadScreen)));
    final model = container.read(threadControllerProvider);
    // 同一 decisionId 在待决列表里只保留最新一张。
    expect(model.cards.map((c) => c.id), ['A10-new']);
    expect(find.text('新版发布确认'), findsOneWidget);
    expect(find.textContaining('已核对 staging 版本 2.3.1 与变更清单'), findsOneWidget);

    await tester.pump(const Duration(seconds: 1));
    await tester.tap(find.text('同意'));
    await tester.pumpAndSettle();

    expect(repo.decideCalls, 1);
    expect(repo.inspectCalls, 1);
    expect(find.textContaining('重试 ·'), findsNothing);
    expect(find.text('新版发布确认'), findsNothing);
    expect(model.cards, isEmpty);
  });

  testWidgets('R30：未知回执在事项抽屉「正在核对」处置，绝不提供重发，折叠项可放回核对', (tester) async {
    final posts = <Json>[];
    final rows = <Json>[
      {
        'subjectKey': 'action:A108',
        'version': 'v1',
        'ref': 'A108',
        'title': '给客户群发进度回复',
        'at': 1767175200000,
        'disposition': 'open',
        'evidenceSummary': '钉钉回执超时，原消息待对账',
      },
      {
        'subjectKey': 'action:A109',
        'version': 'v1',
        'ref': 'A109',
        'title': '发邮件同步排期',
        'at': 1767175200000,
        'disposition': 'folded',
      },
    ];
    final client = _mockHub((request) async {
      if (request.method == 'GET') {
        if (request.url.queryParameters['view'] == 'unknownActions') return _jsonRes({'rows': rows});
        if (request.url.queryParameters['view'] == 'sessionCorrections') return _jsonRes({'rows': []});
      }
      final body = jsonDecode(utf8.decode(request.bodyBytes)) as Json;
      posts.add(body);
      for (final row in rows) {
        if (row['subjectKey'] == body['subjectKey']) row['disposition'] = body['reason'];
      }
      return _jsonRes({
        'requestId': body['requestId'],
        'subjectKey': body['subjectKey'],
        'state': 'applied',
      });
    });
    addTearDown(client.close);
    final s6Repo = S6SubjectRepository(client);
    final guard = ThreadDecisionGuard.forReviews(DemoFeedRepository());

    await pumpThread(
      tester,
      DemoFeedRepository(
        page: const FeedPage(
          items: [],
          status: AppStatus(waiting: 0, running: 0, subjectsVersion: 'sv-1'),
        ),
      ),
      overrides: [
        voiceControllerProvider.overrideWith(SilentVoice.new),
        assistantNameProvider.overrideWith(_FixedName.new),
        s6SubjectRepositoryProvider.overrideWithValue(s6Repo),
        s6SubjectActionsProvider.overrideWith((ref) => S6SubjectActions(s6Repo, guard, onMutated: () {
          ref.invalidate(unknownActionsProvider);
          ref.invalidate(sessionCorrectionsProvider);
        })),
      ],
    );

    // 主聊天流不被未知回执淹没；点顶栏事项按钮进入「正在核对」。
    expect(find.text('给客户群发进度回复'), findsNothing);
    await tester.tap(find.byKey(const ValueKey('header-quiet-matters')));
    await tester.pumpAndSettle();

    expect(find.text('给客户群发进度回复'), findsOneWidget);
    expect(find.text('钉钉回执超时，原消息待对账'), findsOneWidget);
    expect(find.text('重发'), findsNothing);
    expect(find.text('重新发送'), findsNothing);
    expect(find.textContaining('重试'), findsNothing);
    expect(find.text('收起'), findsOneWidget);
    expect(find.text('我已处理'), findsOneWidget);
    expect(find.textContaining('小武会继续核对原动作'), findsOneWidget);

    await tester.tap(find.text('收起'));
    await tester.pumpAndSettle();
    expect(posts.single['op'], 'ackUnknown');
    expect(posts.single['subjectKey'], 'action:A108');
    expect(posts.single['reason'], 'folded');

    // 展开已收起或已处理，放回核对。
    await tester.tap(find.text('已收起或已处理（2）'));
    await tester.pumpAndSettle();
    expect(find.text('发邮件同步排期'), findsOneWidget);
    await tester.tap(find.text('重新放回核对').first);
    await tester.pumpAndSettle();
    expect(posts.last['op'], 'ackUnknown');
    expect(posts.last['reason'], 'open');
  });

  for (final missing in [true, false]) {
    testWidgets('R32 会话提醒已撤下或版本切换时不以时间补造操作凭据，缺失=$missing', (tester) async {
      final card = _askingSessionCard();
      final client = _mockHub((request) async {
        expect(request.method, 'GET');
        if (request.url.queryParameters['view'] == 'snoozeOptions') {
          if (missing) return _jsonRes({}, 404);
          return _jsonRes({
            'decision': {'subjectKey': _key, 'version': _version, 'decisionId': 'D-different'},
          });
        }
        return _jsonRes({'rows': []});
      });
      addTearDown(client.close);
      final repo = S6SubjectRepository(client);
      await pumpThread(
        tester,
        DemoFeedRepository(page: FeedPage(
          items: [CardItem(id: card.id, at: card.updatedAt, card: card)],
          status: const AppStatus(waiting: 1, running: 0, subjectsVersion: 'v'),
        )),
        overrides: [
          voiceControllerProvider.overrideWith(SilentVoice.new),
          ownerTodoRepositoryProvider.overrideWithValue(OwnerTodoRepository(client)),
          s6SubjectActionsProvider.overrideWithValue(
            S6SubjectActions(repo, ThreadDecisionGuard.forReviews(DemoFeedRepository())),
          ),
        ],
      );
      await tester.tap(find.text('忽略/处理'));
      await tester.pumpAndSettle();
      expect(find.text('忽略会话'), findsNothing);
      expect(find.textContaining('请看最新的卡片'), findsOneWidget);
    });
  }

  testWidgets('R32：普通会话卡支持 5 项纠正与已结页撤销；正式审批不出现纠正入口', (tester) async {
    final posts = <Json>[];
    final corrections = <Json>[
      {
        'subjectKey': _key,
        'version': _priorVersion,
        'reason': 'ignore',
        'title': '临时脚本会话',
        'at': 1767175200000,
      },
      {
        'subjectKey': _key,
        'version': _version,
        'reason': 'notMine',
        'title': '同会话另一项',
        'at': 1767175100000,
      },
    ];
    final client = _mockHub((request) async {
      if (request.method == 'GET') {
        final view = request.url.queryParameters['view'];
        if (view == 'snoozeOptions') {
          return _jsonRes({
            'zone': 'Asia/Shanghai',
            'decision': {'subjectKey': _key, 'version': _version, 'decisionId': 'D-session'},
            'choices': [],
          });
        }
        if (view == 'unknownActions') return _jsonRes({'rows': []});
        if (view == 'sessionCorrections') return _jsonRes({'rows': corrections});
      }
      final body = jsonDecode(utf8.decode(request.bodyBytes)) as Json;
      posts.add(body);
      if (body['op'] == 'correctSession' && body['reason'] == 'undo') {
        corrections.removeWhere((row) => row['subjectKey'] == body['subjectKey'] && row['version'] == body['version']);
      }
      return _jsonRes({
        'requestId': body['requestId'],
        'subjectKey': body['subjectKey'],
        'state': 'applied',
      });
    });
    addTearDown(client.close);
    final s6Repo = S6SubjectRepository(client);
    final ownerRepo = OwnerTodoRepository(client);
    final guard = ThreadDecisionGuard.forReviews(DemoFeedRepository());

    final ordinary = _askingSessionCard();
    final approval = _askingSessionCard(
      id: 'session_approval:1',
      subjectId: 'session:perm1',
      headline: '允许执行部署命令',
      approval: true,
    );

    await pumpThread(
      tester,
      DemoFeedRepository(
        page: FeedPage(
          items: [
            CardItem(id: ordinary.id, at: ordinary.updatedAt, card: ordinary),
            CardItem(id: approval.id, at: '2026-12-31T10:01:00Z', card: approval),
          ],
          status: const AppStatus(waiting: 2, running: 0, subjectsVersion: 'sv-2'),
        ),
      ),
      overrides: [
        voiceControllerProvider.overrideWith(SilentVoice.new),
        assistantNameProvider.overrideWith(_FixedName.new),
        ownerTodoRepositoryProvider.overrideWithValue(ownerRepo),
        s6SubjectRepositoryProvider.overrideWithValue(s6Repo),
        s6SubjectActionsProvider.overrideWith((ref) => S6SubjectActions(s6Repo, guard, onMutated: () {
          ref.invalidate(unknownActionsProvider);
          ref.invalidate(sessionCorrectionsProvider);
        })),
      ],
    );

    // 只有普通会话卡有「忽略/处理」，正式审批卡绝对没有。
    expect(find.text('忽略/处理'), findsOneWidget);
    expect(
      find.descendant(of: find.byKey(ValueKey('stream-decide-${approval.id}')), matching: find.text('忽略/处理')),
      findsNothing,
    );

    await tester.tap(find.text('忽略/处理'));
    await tester.pumpAndSettle();
    for (final label in ['交给小武', '我已处理', '不需要跟进', '不是我的事', '忽略会话']) {
      expect(find.text(label), findsOneWidget);
    }

    await tester.tap(find.text('交给小武'));
    await tester.pumpAndSettle();
    expect(posts.single['op'], 'correctSession');
    expect(posts.single['subjectKey'], _key);
    expect(posts.single['version'], _version);
    expect(posts.single['reason'], 'delegate');

    // 打开事项抽屉 → 「已结」查看并撤销。
    await tester.tap(find.byKey(const ValueKey('header-pending-pill')));
    await tester.pumpAndSettle();
    await tester.tap(find.textContaining('已结'));
    await tester.pumpAndSettle();
    expect(find.text('已忽略与已处理的会话'), findsOneWidget);
    expect(find.text('临时脚本会话'), findsOneWidget);

    expect(find.text('同会话另一项'), findsOneWidget);
    await tester.tap(find.text('撤销').first);
    await tester.pumpAndSettle();
    expect(posts.last['op'], 'correctSession');
    expect(posts.last['subjectKey'], _key);
    expect(posts.last['version'], _priorVersion);
    expect(posts.last['reason'], 'undo');
    expect(find.text('临时脚本会话'), findsNothing);
    expect(find.text('同会话另一项'), findsOneWidget);
  });

  test('旧中枢缺少视图或返回 404 时，providers 静默降级为空列表不抛错', () async {
    final client = _mockHub((_) async => _jsonRes({'error': '没有这个视图'}, 400));
    addTearDown(client.close);
    final container = ProviderContainer(
      overrides: [
        feedRepositoryProvider.overrideWithValue(
          DemoFeedRepository(
            page: const FeedPage(items: [], status: AppStatus(waiting: 0, running: 0, subjectsVersion: 'old-v1')),
          ),
        ),
        s6SubjectRepositoryProvider.overrideWithValue(S6SubjectRepository(client)),
      ],
    );
    addTearDown(container.dispose);
    container.read(feedControllerProvider);
    await Future<void>.delayed(Duration.zero);
    expect(await container.read(unknownActionsProvider.future), isEmpty);
    expect(await container.read(sessionCorrectionsProvider.future), isEmpty);
  });

  testWidgets('P1-4：同会话多话题纠正互不串扰，超时与重开抽屉后仅原话题进入查回执，另一话题可独立撤销', (tester) async {
    final posts = <Json>[];
    final receipts = <String>[];
    var failTopicA = true;
    var topicAReceiptApplied = false;
    final corrections = <Json>[
      {
        'subjectKey': _key,
        'version': _priorVersion,
        'reason': 'handled',
        'title': '话题 A',
        'at': 1767175200000,
      },
      {
        'subjectKey': _key,
        'version': _version,
        'reason': 'notMine',
        'title': '话题 B',
        'at': 1767175100000,
      },
    ];
    final client = _mockHub((request) async {
      if (request.method == 'GET') {
        final view = request.url.queryParameters['view'];
        if (view == 'unknownActions') return _jsonRes({'rows': []});
        if (view == 'sessionCorrections') return _jsonRes({'rows': corrections});
        if (request.url.path == '/api/app/subject-receipt') {
          final reqId = request.url.queryParameters['requestId']!;
          receipts.add(reqId);
          if (!topicAReceiptApplied) return _jsonRes({}, 404);
          corrections.removeWhere((row) => row['version'] == _priorVersion);
          return _jsonRes({'requestId': reqId, 'subjectKey': _key, 'state': 'applied'});
        }
      }
      final body = jsonDecode(utf8.decode(request.bodyBytes)) as Json;
      posts.add(body);
      if (body['op'] == 'correctSession' && body['version'] == _priorVersion && failTopicA) {
        failTopicA = false;
        throw TimeoutException('network timeout');
      }
      if (body['op'] == 'correctSession' && body['reason'] == 'undo') {
        corrections.removeWhere((row) => row['subjectKey'] == body['subjectKey'] && row['version'] == body['version']);
      }
      return _jsonRes({
        'requestId': body['requestId'],
        'subjectKey': body['subjectKey'],
        'state': 'applied',
      });
    });
    addTearDown(client.close);
    final s6Repo = S6SubjectRepository(client);
    final guard = ThreadDecisionGuard.forReviews(DemoFeedRepository());

    await pumpThread(
      tester,
      DemoFeedRepository(
        page: const FeedPage(
          items: [],
          status: AppStatus(waiting: 0, running: 0, subjectsVersion: 'sv-multi'),
        ),
      ),
      overrides: [
        voiceControllerProvider.overrideWith(SilentVoice.new),
        assistantNameProvider.overrideWith(_FixedName.new),
        s6SubjectRepositoryProvider.overrideWithValue(s6Repo),
        s6SubjectActionsProvider.overrideWith((ref) => S6SubjectActions(s6Repo, guard, onMutated: () {
          ref.invalidate(unknownActionsProvider);
          ref.invalidate(sessionCorrectionsProvider);
        })),
      ],
    );

    final topicACard = find.byKey(const ValueKey('session-correction-$_key-$_priorVersion'));
    final topicBCard = find.byKey(const ValueKey('session-correction-$_key-$_version'));

    // 打开事项抽屉 -> 已结，点话题 A 撤销触发超时。
    await tester.tap(find.byKey(const ValueKey('header-quiet-matters')));
    await tester.pumpAndSettle();
    await tester.tap(find.textContaining('已结'));
    await tester.pumpAndSettle();

    await tester.tap(find.descendant(of: topicACard, matching: find.text('撤销')));
    await tester.pumpAndSettle();

    // 话题 A 进入「查这次请求」，但话题 B 绝不能被污染，仍保留独立可点的「撤销」。
    expect(find.descendant(of: topicACard, matching: find.text('查这次请求')), findsOneWidget);
    expect(find.descendant(of: topicBCard, matching: find.text('查这次请求')), findsNothing);
    expect(find.descendant(of: topicBCard, matching: find.text('撤销')), findsOneWidget);

    // 独立撤销话题 B 成功，不查话题 A 的回执。
    await tester.tap(find.descendant(of: topicBCard, matching: find.text('撤销')));
    await tester.pumpAndSettle();
    expect(receipts, isEmpty);
    expect(topicBCard, findsNothing);
    expect(topicACard, findsOneWidget);

    // 关闭再重开抽屉（模拟离线重连/重启恢复）：话题 A 自动恢复待核对状态，点「查这次请求」核销原编号且不重发。
    await tester.tap(find.byTooltip('关闭'));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const ValueKey('header-quiet-matters')));
    await tester.pumpAndSettle();
    await tester.tap(find.textContaining('已结'));
    await tester.pumpAndSettle();

    expect(find.descendant(of: topicACard, matching: find.text('查这次请求')), findsOneWidget);
    topicAReceiptApplied = true;
    final postsBeforeLookup = posts.length;
    await tester.tap(find.descendant(of: topicACard, matching: find.text('查这次请求')));
    await tester.pumpAndSettle();
    expect(posts.length, postsBeforeLookup);
    expect(receipts, hasLength(1));
    expect(topicACard, findsNothing);
  });

  testWidgets('P2-9 & P0：手机端展示上下文阶段状态、提供「重试超长消息」入口并收拢 3 个以上后台在跑卡', (tester) async {
    final spoken = <String>[];
    final runningCards = [
      for (var i = 1; i <= 4; i++)
        CardItem(
          id: 'J$i',
          at: '2026-12-31T10:0$i:00Z',
          card: AppCard(
            id: 'J$i',
            kind: CardKind.running,
            tone: CardTone.run,
            label: '在办',
            intent: 'task',
            subject: SubjectRef(type: SubjectType.work, id: 'J$i'),
            headline: '后台任务 $i',
            risk: Risk.low,
            secondary: const [CardAction(label: '停下', decision: Decision.reject)],
            progress: const Progress(stage: '执行中'),
            updatedAt: '2026-12-31T10:0$i:00Z',
          ),
        ),
    ];
    final repo = _SayCaptureRepo(
      FeedPage(
        items: [
          ...runningCards,
          const MessageItem(
            id: 'c10',
            at: '2026-12-31T10:09:00Z',
            speaker: Speaker.xuanwu,
            text: '这一条太长，这个模型一次装不下。我没有只看半截，整条先收着，还没看，正在倒数的动作也先按住。',
          ),
        ],
        status: const AppStatus(
          waiting: 0,
          running: 4,
          stateText: '正在整理上下文 · 6 秒',
          subjectsVersion: 'sv-r47',
        ),
      ),
      spoken,
    );

    await pumpThread(
      tester,
      repo,
      overrides: [voiceControllerProvider.overrideWith(SilentVoice.new)],
    );

    // 1) 顶栏显示后台阶段状态。
    expect(find.text('正在整理上下文 · 6 秒'), findsOneWidget);

    // 2) 4 张在跑卡收拢为单行可展开摘要，默认不铺满对话流，点开后可看到全部在跑项。
    final runningGroup = find.byKey(const ValueKey('stream-running-group'));
    expect(runningGroup, findsOneWidget);
    expect(find.text('后台任务 1'), findsNothing);
    await tester.tap(runningGroup);
    await tester.pumpAndSettle();
    expect(find.text('后台任务 1'), findsOneWidget);

    // 3) 检测到暂存超长消息提示时，提供一键「重试超长消息」入口并走普通主人发言提交。
    final retryBar = find.byKey(const ValueKey('held-oversize-retry-bar'));
    expect(retryBar, findsOneWidget);
    await tester.tap(find.descendant(of: retryBar, matching: find.text('重试超长消息')));
    await tester.pumpAndSettle();
    expect(spoken, contains('重试超长消息'));
  });

  testWidgets('P0：手机端在超长消息重试旁提供「取消超长消息」入口（中英文精确命令），仅走主人发言不放行动作，取消后隐藏', (tester) async {
    final spoken = <String>[];
    final decided = <String>[];
    final notice = const MessageItem(
      id: 'c20',
      at: '2026-12-31T10:09:00Z',
      speaker: Speaker.xuanwu,
      text: '这一条太长，这个模型一次装不下。我没有只看半截，整条先收着，还没看，正在倒数的动作也先按住。',
    );
    final repo = _SayCaptureRepo(
      FeedPage(
        items: [notice],
        status: const AppStatus(waiting: 0, running: 0, subjectsVersion: 'sv-discard'),
      ),
      spoken,
      decided: decided,
    );

    await pumpThread(
      tester,
      repo,
      overrides: [voiceControllerProvider.overrideWith(SilentVoice.new)],
    );

    final retryBar = find.byKey(const ValueKey('held-oversize-retry-bar'));
    expect(retryBar, findsOneWidget);
    expect(find.descendant(of: retryBar, matching: find.text('重试超长消息')), findsOneWidget);
    final discardZh = find.descendant(of: retryBar, matching: find.text('取消超长消息'));
    expect(discardZh, findsOneWidget);
    await tester.tap(discardZh);
    await tester.pumpAndSettle();
    expect(spoken, ['取消超长消息']);
    expect(decided, isEmpty);

    // 切换英文后使用精确命令 "discard oversized messages"。
    final prevLang = appLanguage.value;
    addTearDown(() => appLanguage.value = prevLang);
    appLanguage.value = 'en-US';
    final spokenEn = <String>[];
    final decidedEn = <String>[];
    final repoEn = _SayCaptureRepo(
      FeedPage(
        items: [notice],
        status: const AppStatus(waiting: 0, running: 0, subjectsVersion: 'sv-discard-en'),
      ),
      spokenEn,
      decided: decidedEn,
    );
    await pumpThread(
      tester,
      repoEn,
      overrides: [voiceControllerProvider.overrideWith(SilentVoice.new)],
    );
    expect(find.descendant(of: retryBar, matching: find.text('Retry oversized messages')), findsOneWidget);
    final discardEn = find.descendant(of: retryBar, matching: find.text('Discard oversized messages'));
    expect(discardEn, findsOneWidget);
    await tester.tap(discardEn);
    await tester.pumpAndSettle();
    expect(spokenEn, ['discard oversized messages']);
    expect(decidedEn, isEmpty);

    // 收到取消回执或英文回执后，hasHeldOversizeMessage 立即归零。
    expect(
      hasHeldOversizeMessage([
        notice,
        const MessageItem(id: 'c21', at: '2026-12-31T10:10:00Z', speaker: Speaker.xuanwu, text: '已取消 1 条超长消息。'),
      ]),
      isFalse,
    );
    expect(
      hasHeldOversizeMessage([
        notice,
        const MessageItem(id: 'c22', at: '2026-12-31T10:10:00Z', speaker: Speaker.xuanwu, text: 'Discarded 1 held messages.'),
      ]),
      isFalse,
    );
  });
}

class _SayCaptureRepo extends DemoFeedRepository implements FeedConnectivity {
  _SayCaptureRepo(FeedPage page, this.spoken, {this.decided}) : super(page: page);
  final List<String> spoken;
  final List<String>? decided;
  @override
  final ValueNotifier<bool> online = ValueNotifier(true);

  @override
  Future<FeedPage> inspect() => load();

  @override
  Future<void> say(String text, {AppCard? card}) async {
    spoken.add(text);
  }

  @override
  Future<void> decide(AppCard card, CardDecisionRequest request) async {
    decided?.add('${card.id}:${request.decision.name}');
    return super.decide(card, request);
  }
}
