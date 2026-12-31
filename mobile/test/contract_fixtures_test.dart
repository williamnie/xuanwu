import 'package:xuanwu_mobile/contract/run_turn_detail.dart';
import 'dart:convert';
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:xuanwu_mobile/contract/app_contract.dart';
import 'package:xuanwu_mobile/contract/run_contract.dart';
import 'package:xuanwu_mobile/contract/agent_session_contract.dart';
import 'package:xuanwu_mobile/contract/app_subjects.dart';
import 'package:xuanwu_mobile/contract/owner_todos.dart';

/// 与后端 `backend-ts/src/app/appContract.test.ts` 共用 `contract/fixtures/`：
/// 后端校验 fixtures 符合 JSON Schema，这里校验 Dart 模型能无损往返。任何一边漂移都会失败。
Object? fixture(String name) => jsonDecode(File('contract/fixtures/$name').readAsStringSync());

void main() {
  test('本人待办使用中枢日期和提醒时刻，不读旧版待办模型', () {
    final json = fixture('owner_todos.json')! as Json;
    final page = OwnerTodoList.fromJson(json);
    expect(page.zone, 'Asia/Shanghai');
    expect(page.today, '2027-03-08');
    expect(page.todos.single.remindWall, '2027-03-08 15:00');
    expect(page.todos.single.key, 'todo:7');
  });
  test('会话选版、提交、回执和快照版本按同一份合同往返', () {
    final flow = fixture('subject_review_flow.json')! as Json;
    final commits = flow['commits']! as Json, request = flow['request']! as Json;
    final receipt = flow['receipt']! as Json, status = flow['status']! as Json;
    expect(SubjectCommits.fromJson(commits).toJson(), commits);
    expect(SubjectReview.fromJson(request).toJson(), request);
    expect(SubjectReceipt.fromJson(receipt).applied, isTrue);
    expect(SubjectReceipt.fromJson(receipt).toJson(), receipt);
    final row = (flow['detail'] as Json)['row'] as Json;
    final result = row['result'] as Json;
    final card = AppCard.fromJson(flow['card'] as Json);
    expect(card.body, contains(result['text'] as String));
    expect(card.facts!.single.value, result['oid']);
    expect(card.toJson(), flow['card']);
    final cancel = flow['closeUnreceived']! as Json;
    final rejected = flow['rejectedReceipt']! as Json;
    expect(CloseUnreceived.fromJson(cancel).toJson(), cancel);
    expect(SubjectReceipt.fromJson(rejected).applied, isFalse);
    expect(SubjectReceipt.fromJson(rejected).toJson(), rejected);
    for (final key in ['takeoverReceipt', 'watchReceipt']) {
      final json = flow[key] as Json;
      expect(SubjectReceipt.fromJson(json).applied, isTrue);
      expect(SubjectReceipt.fromJson(json).toJson(), json);
    }
    expect(AppStatus.fromJson(status).toJson(), status);
  });
  test('倒数露面带上这一轮的版本', () {
    final shown = fixture('card_shown.json')! as Json;
    expect(AppCardShown.fromJson(shown).toJson(), shown);
  });

  test('手机看板列表、详情和挪动请求无损往返', () {
    final list = fixture('issue_list.json')! as Json;
    final detail = fixture('issue_detail.json')! as Json;
    final move = fixture('issue_move.json')! as Json;
    expect(AppIssueList.fromJson(list).toJson(), list);
    expect(AppIssueDetail.fromJson(detail).toJson(), detail);
    expect(AppIssueMove.fromJson(move).toJson(), move);
  });
  test('the optional self-start card assessment round trips', () {
    final json = fixture('self_start_card.json')! as Json;
    expect(AppCard.fromJson(json).selfStart?.score, 82);
    expect(AppCard.fromJson(json).toJson(), json);
  });
  test('native turn detail round trips full items', () {
    final json = fixture('run_turn_detail.json')! as Json;
    expect(RunTurnDetail.fromJson(json).toJson(), json);
  });
  test('brief page and SSE upsert round-trip with kind and read state', () {
    final json = fixture('brief_page.json')! as Json;
    final page = FeedPage.fromJson(json);
    expect(page.toJson(), json);
    final brief = page.items.single as BriefItem;
    expect(brief.label, '早报');
    expect(brief.briefId, 42);
    expect(brief.readAt, isEmpty);
    final event = {'type': 'feed.upsert', 'item': brief.toJson()};
    expect(StreamEvent.fromJson(event).toJson(), event);
    final read = {...brief.toJson(), 'read_at': '2026-11-09T09:00:00Z'};
    expect(BriefItem.fromJson(read).toJson(), read);
    expect(BriefItem.fromJson({...read, 'kind': 'evening'}).label, '晚报');
    expect(BriefItem.fromJson({...read, 'kind': 'manual'}).label, '简报');
  });
  test('push registration and presence round-trip', () {
    final pushTest = fixture('push_test.json')! as Json;
    expect(PushTestResult.fromJson(pushTest).toJson(), pushTest);
    expect(PushTestResult.fromJson(pushTest).label, '玄武尚未配置推送服务，请先在电脑上配置服务账号');
    expect(const PushTestResult('AUTH_ERROR').label, '玄武的推送凭据认证失败，请在电脑上检查服务账号');
    final health = fixture('push_health.json')! as Json;
    expect(PushHealth.fromJson(health).toJson(), health);
    for (final value in (fixture('push_requests.json')! as List).cast<Json>()) {
      expect(value.containsKey('token') ? PushTokenRequest.fromJson(value).toJson() : PresenceRequest.fromJson(value).toJson(), value);
    }
  });
  test('run contract round-trips and events update existing entries', () {
    final json = fixture('run_timeline.json')! as Json;
    var run = RunTimeline.fromJson(json);
    expect(run.toJson(), json);
    final events = (fixture('run_events.json')! as List).cast<Json>();
    run = run.apply(events.first).apply(events.first).apply(events.last);
    expect(run.entries.where((e) => e.id == 'e'), hasLength(1));
    expect(run.entries.last.retractable, true);
    expect(run.active, false);
  });
  test('决定编号、依据和事项可原样读取，旧版不提供时不补造', () {
    final page = fixture('feed_page.json')! as Json;
    final card = ((page['items']! as List)[1] as Json)['card'] as Json;
    final context = SubjectEvidence.fromJson(card);
    expect(context.decisionId, 'A1201');
    expect(context.matterId, startsWith('matter:v1:'));
    expect(context.basisVersion, hasLength(64));
    expect(context.evidenceSummary, '已核对 2 条记录');
    expect(AppCard.fromJson(card).toJson(), card);
    final legacy = Map<String, Object?>.of(card)..removeWhere((key, _) => context.toJson().containsKey(key));
    expect(SubjectEvidence.fromJson(legacy).toJson(), isEmpty);
    expect(AppCard.fromJson(legacy).toJson(), legacy);
  });

  test('feed page fixture round-trips through Dart models', () {
    final json = fixture('feed_page.json')! as Map<String, Object?>;
    final page = FeedPage.fromJson(json);
    expect(page.items, hasLength(3));
    expect(page.status.waiting, 3);
    expect(page.toJson(), equals(json));
  });

  test('message citing a card round-trips with its reference', () {
    final json = fixture('message_about_card.json')! as Json;
    final item = FeedItem.fromJson(json) as MessageItem;
    expect(item.about?.cardId, 'rule:1');
    expect(item.toJson(), equals(json));
  });

  test('message attachments round-trip; say request carries upload ids in order', () {
    final json = fixture('message_attachments.json')! as Json;
    final message = FeedItem.fromJson(json['message']! as Json) as MessageItem;
    expect(message.attachments.map((a) => a.kind), [AttachmentKind.image, AttachmentKind.file]);
    expect(message.toJson(), equals(json['message']));
    final upload = AppAttachment.fromJson(json['upload']! as Json);
    expect(upload.toJson(), equals(json['upload']));
    expect(upload.contentPath, '/api/app/uploads/upload_4f1c0a7e2b3d4c5e9a8b7c6d5e4f3a21/content');
    expect(SayRequest('登录页这两个按钮错位了', attachments: [upload, message.attachments[1]]).toJson(), equals(json['say']));
  });

  test('agent list for @ round-trips; an unusable one says why', () {
    final json = fixture('agent_list.json')! as Json;
    final list = AppAgentList.fromJson(json);
    expect(list.agents.map((a) => a.id), ['codex', 'claude', 'agy', 'hermes']);
    expect(list.agents.map((a) => a.problem == null), [true, true, false, true]);
    expect(list.toJson(), equals(json));
  });

  test('reply tools round-trip in call order with their states', () {
    final json = fixture('message_tools.json')! as Json;
    final message = FeedItem.fromJson(json) as MessageItem;
    expect(message.tools.map((t) => t.state), [ToolState.done, ToolState.running, ToolState.error]);
    expect(message.toJson(), equals(json));
  });

  test('stream event fixtures round-trip through Dart models', () {
    final events = (fixture('stream_events.json')! as List<Object?>).cast<Map<String, Object?>>();
    for (final json in events) {
      expect(StreamEvent.fromJson(json).toJson(), equals(json));
    }
  });

  test('desktop agent session card and view round-trip (ADR 2.11)', () {
    final card = fixture('agent_session_card.json')! as Json;
    final parsed = AppCard.fromJson(card);
    expect(parsed.toJson(), equals(card));
    expect(parsed.isAgentSession, isTrue);
    expect(parsed.isAgentPermission, isFalse);
    expect(parsed.id.startsWith(agentSessionCardPrefix), isTrue);
    final session = fixture('agent_session.json')! as Json;
    expect(AgentSession.fromJson(session).toJson(), equals(session));
    final question = fixture('agent_session_question_card.json')! as Json;
    final parsedQuestion = AppCard.fromJson(question);
    expect(parsedQuestion.toJson(), question);
    expect(parsedQuestion.needsYou, isTrue);
    expect(parsedQuestion.primaryNavigation?.label, '看会话');
    expect(parsedQuestion.primary, isNull);
    expect(() => CardNavigation.fromJson({'label': '看会话', 'action': 'unknown'}), throwsFormatException);
    final legacy = {...card, 'primary': {'label': '知道了', 'decision': 'approve'}, 'secondary': <Object>[]}
      ..remove('primary_navigation');
    expect(AppCard.fromJson(legacy).sessionSeenAction?.toJson(), {'label': '先不看', 'decision': 'approve'});
  });

  test('todo list fixture round-trips through Dart models', () {
    final json = fixture('todo_list.json')! as Json;
    final list = AppTodoList.fromJson(json);
    expect(list.toJson(), equals(json));
    expect(list.open.single.cardId, 'todo:21');
    expect(list.closed.first.closedBy, TodoClosedBy.reply);
    expect(list.closed.last.chat, isNull);
    expect(() => AppTodo.fromJson({...list.open.single.toJson(), 'status': 'later'}), throwsFormatException);
  });

  test('app settings fixture round-trips through Dart models', () {
    final json = fixture('app_settings.json')! as Json;
    final settings = AppSettings.fromJson(json);
    expect(settings.toJson(), equals(json));
    expect(settings.proactive.waitMinutes, 60);
    expect(settings.hostShellAllowed.single.program, 'chrome-use');
    expect(settings.sessionNotify, SessionNotify.unseen);
    final legacy = AppSettings.fromJson({...json}..remove('session_notify'));
    expect((legacy.sessionNotify, legacy.sessionNotifySupported), (SessionNotify.unseen, false));
    expect(legacy.toJson().containsKey('session_notify'), isFalse);
    expect(SessionNotify.parse('later'), SessionNotify.unseen);
  });

  test('review kind fixtures round-trip through Dart models', () {
    for (final json in (fixture('review_cards.json')! as List).cast<Map<String, Object?>>()) {
      expect(AppCard.fromJson(json).toJson(), equals(json));
    }
  });

  test('schema export lists every contract the app models', () {
    final schema = fixtureSchema();
    expect(schema['contract'], appContract);
    expect((schema['schemas'] as Map).keys, containsAll(<String>[
      'app.card.v1',
      'app.feed_item.v1',
      'app.feed_page.v1',
      'app.stream_event.v1',
      'app.card_decision.v1',
      'app.meta.v1',
    ]));
  });

  test('收起交付只对支持此操作的 hub 开放，并且核对 Handoff 与版本', () {
    final page = FeedPage.fromJson(fixture('delivered_group_page.json') as Json);
    final cards = page.items.whereType<CardItem>().map((item) => item.card);
    expect(cards.first.canHideDelivery, isTrue);
    expect(cards.last.canHideDelivery, isFalse);
    final body = fixture('hide_delivery.json') as Json;
    expect(HideDeliveryRequest.fromJson(body).toJson(), body);
    expect(body, HideDeliveryRequest(handoffId: cards.first.subject.id, expectedRevision: cards.first.hideDeliveryRevision!, expectedUpdatedAt: cards.first.updatedAt).toJson());
  });

  test('decisions use the Action Gate wire names', () {
    expect(Decision.values.map(wireName), ['approve', 'request_changes', 'reject', 'snooze', 'approve_always']);
  });

  test('unknown enum values fail loudly instead of guessing', () {
    final json = (fixture('feed_page.json')! as Map<String, Object?>);
    final card = Map<String, Object?>.from(((json['items']! as List<Object?>)[1]! as Map<String, Object?>)['card']! as Map<String, Object?>)
      ..['kind'] = 'mystery';
    expect(() => AppCard.fromJson(card), throwsFormatException);
  });

  test('a card with a subject type this app does not know is skipped, the rest of the page still loads', () {
    final page = FeedPage.fromJson({
      'contract': 'app.v1',
      'status': {'waiting': 0, 'running': 0},
      'items': [
        {'type': 'message', 'id': 'm1', 'role': 'xuanwu', 'text': '早', 'at': '2026-11-07T00:00:00Z'},
        {'type': 'card', 'id': 'future:1', 'at': '2026-11-07T00:00:01Z', 'card': {
          'schema': 'app.card.v1', 'id': 'future:1', 'kind': 'delivered', 'tone': 'done', 'label': '新类型',
          'subject_ref': {'type': 'some_future_subject', 'id': 'x'}, 'headline': '未来的卡片', 'risk': 'low',
          'secondary': <Object>[], 'updated_at': '2026-11-07T00:00:01Z'}},
      ],
    });
    expect(page.items.map((item) => item.id), ['m1']);
  });
}

Map<String, Object?> fixtureSchema() =>
    jsonDecode(File('contract/app.v1.schema.json').readAsStringSync()) as Map<String, Object?>;
