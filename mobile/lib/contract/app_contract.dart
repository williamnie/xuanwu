/// 与 `backend-ts/src/app/appContract.ts`（合同 `app.v1`）一一对应的 Dart 模型。
///
/// 规则：
/// - 后端是唯一定义；导出的 JSON Schema 在 `mobile/contract/app.v1.schema.json`。
/// - 改字段时后端、schema、`mobile/contract/fixtures/`、本文件在同一个 PR 修改；
///   `test/contract_fixtures_test.dart` 会对 fixtures 做 fromJson → toJson 往返比较，拦住漂移。
/// - 时间字段保留原始 RFC 3339 字符串，避免往返时丢失时区写法；需要比较时用 `*Time` getter。
library;

import 'soul_change.dart';
import '../l10n/l10n.dart';

const String appContract = 'app.v1';

// ---------------------------------------------------------------------------
// 枚举：线上的值是 snake_case

enum CardKind { decide, running, delivered }

enum CardTone { wait, run, problem, done, xuanwu }

enum Decision { approve, requestChanges, reject, snooze, approveAlways }

enum Risk { low, high }

enum ProgressStepState { done, active, pending, failed }

enum SubjectType { inboxDecision, actionProposal, handoff, work, run, autonomySuggestion, ruleSuggestion, skillCandidate, agentSession }

enum Speaker { xuanwu, user }

enum BriefKind { morning, evening, manual }

String wireName(Enum value) =>
    value.name.replaceAllMapped(RegExp('[A-Z]'), (m) => '_${m[0]!.toLowerCase()}');

T _enum<T extends Enum>(List<T> values, Object? wire) {
  for (final value in values) {
    if (wireName(value) == wire) return value;
  }
  throw FormatException('unknown ${T.toString()} value: $wire');
}

// ---------------------------------------------------------------------------
// 小工具

typedef Json = Map<String, Object?>;

/// 桌面会话卡的 id 前缀（`agent_session:<agent>:<session_id>`，ADR 2.11）。
const agentSessionCardPrefix = 'agent_session:';

Json _map(Object? value) {
  if (value is Map) return value.cast<String, Object?>();
  throw FormatException('expected object, got $value');
}

List<T> _list<T>(Object? value, T Function(Json) parse) {
  if (value == null) return const [];
  if (value is List) return value.map((e) => parse(_map(e))).toList(growable: false);
  throw FormatException('expected array, got $value');
}

List<T>? _optList<T>(Object? value, T Function(Json) parse) => value == null ? null : _list(value, parse);

String _str(Json json, String key) {
  final value = json[key];
  if (value is String) return value;
  throw FormatException('expected string at $key, got $value');
}

String? _optStr(Json json, String key) => json[key] as String?;

int? _optInt(Json json, String key) => (json[key] as num?)?.toInt();

/// 只写非空字段，和后端的可选字段一致。
Json _compact(Map<String, Object?> fields) =>
    {for (final e in fields.entries) if (e.value != null) e.key: e.value};

// ---------------------------------------------------------------------------
// 卡片 app.card.v1

class CardAction {
  const CardAction({required this.label, required this.decision});
  factory CardAction.fromJson(Json json) =>
      CardAction(label: _str(json, 'label'), decision: _enum(Decision.values, json['decision']));

  final String label;
  final Decision decision;

  Json toJson() => {'label': label, 'decision': wireName(decision)};
}

class CardNavigation {
  const CardNavigation({required this.label});
  factory CardNavigation.fromJson(Json json) {
    if (json['action'] != 'open_session') throw const FormatException('unsupported card navigation');
    return CardNavigation(label: _str(json, 'label'));
  }
  final String label;
  Json toJson() => {'label': label, 'action': 'open_session'};
}

class CardChoice {
  const CardChoice({required this.id, required this.label, this.detail, this.risk});
  factory CardChoice.fromJson(Json json) => CardChoice(
        id: _str(json, 'id'),
        label: _str(json, 'label'),
        detail: _optStr(json, 'detail'),
        risk: json['risk'] == null ? null : _enum(Risk.values, json['risk']),
      );

  final String id;
  final String label;
  final String? detail;
  final Risk? risk;

  Json toJson() => _compact({'id': id, 'label': label, 'detail': detail, 'risk': risk == null ? null : wireName(risk!)});
}

class Evidence {
  const Evidence({required this.label, required this.text, this.sourceRef});
  factory Evidence.fromJson(Json json) =>
      Evidence(label: _str(json, 'label'), text: _str(json, 'text'), sourceRef: _optStr(json, 'source_ref'));

  final String label;
  final String text;
  final String? sourceRef;

  Json toJson() => _compact({'label': label, 'text': text, 'source_ref': sourceRef});
}

class Fact {
  const Fact({required this.label, required this.value, this.key});
  factory Fact.fromJson(Json json) =>
      Fact(label: _str(json, 'label'), value: _str(json, 'value'), key: json['key'] as String?);

  final String label;
  final String value;

  /// 机器可读的键（project / what / short_title …）；label 随 hub 语言变，按它取值。旧 hub 没有。
  final String? key;

  Json toJson() => _compact({'label': label, 'value': value, 'key': key});
}

class ProgressStep {
  const ProgressStep({required this.text, required this.state});
  factory ProgressStep.fromJson(Json json) =>
      ProgressStep(text: _str(json, 'text'), state: _enum(ProgressStepState.values, json['state']));

  final String text;
  final ProgressStepState state;

  Json toJson() => {'text': text, 'state': wireName(state)};
}

class Progress {
  const Progress({required this.stage, this.done, this.total, this.steps});
  factory Progress.fromJson(Json json) => Progress(
        stage: _str(json, 'stage'),
        done: _optInt(json, 'done'),
        total: _optInt(json, 'total'),
        steps: _optList(json['steps'], ProgressStep.fromJson),
      );

  final String stage;
  final int? done;
  final int? total;
  final List<ProgressStep>? steps;

  /// 0–1；没有 done/total 时为 null（画不定进度）。
  double? get fraction => (done != null && total != null && total! > 0) ? done! / total! : null;

  Json toJson() => _compact({'stage': stage, 'done': done, 'total': total, 'steps': steps?.map((s) => s.toJson()).toList()});
}

class SubjectRef {
  const SubjectRef({required this.type, required this.id});
  factory SubjectRef.fromJson(Json json) => SubjectRef(type: _enum(SubjectType.values, json['type']), id: _str(json, 'id'));

  final SubjectType type;
  final String id;

  Json toJson() => {'type': wireName(type), 'id': id};
}

class RunRef {
  const RunRef({required this.runId, required this.agent});
  factory RunRef.fromJson(Json json) => RunRef(runId: _str(json, 'run_id'), agent: _str(json, 'agent'));

  final String runId;
  final String agent;

  Json toJson() => {'run_id': runId, 'agent': agent};
}

class PersonRef {
  const PersonRef({required this.key, required this.name, this.note});
  factory PersonRef.fromJson(Json json) => PersonRef(key: _str(json, 'key'), name: _str(json, 'name'), note: _optStr(json, 'note'));

  final String key;
  final String name;
  final String? note;

  Json toJson() => _compact({'key': key, 'name': name, 'note': note});
}

class UndoRef {
  const UndoRef({required this.token, required this.expiresAt});
  factory UndoRef.fromJson(Json json) => UndoRef(token: _str(json, 'token'), expiresAt: _str(json, 'expires_at'));

  final String token;
  final String expiresAt;

  Json toJson() => {'token': token, 'expires_at': expiresAt};
}

class SelfStartAssessment {
  const SelfStartAssessment({required this.score, required this.reason, required this.source});

  factory SelfStartAssessment.fromJson(Json json) => SelfStartAssessment(
        score: json['score'] as num,
        reason: _str(json, 'reason'),
        source: _str(json, 'source'),
      );

  final num score;
  final String reason;
  final String source;
  Json toJson() => {'score': score, 'reason': reason, 'source': source};
}

class AppCard {
  const AppCard({
    required this.id,
    required this.kind,
    required this.tone,
    required this.label,
    required this.subject,
    required this.headline,
    required this.risk,
    required this.secondary,
    required this.updatedAt,
    this.matterId,
    this.decisionId,
    this.basisVersion,
    this.evidenceSummary,
    this.source,
    this.resumeCommand,
    this.body,
    this.previousBody,
    this.soulChange,
    this.selfStart,
    this.evidence,
    this.facts,
    this.choices,
    this.defaultChoice,
    this.primary,
    this.primaryNavigation,
    this.progress,
    this.runRef,
    this.person,
    this.revisedByUser,
    this.reviewKind,
    this.intent,
    this.followupAvailable,
    this.hideDeliveryRevision,
    this.undo,
    this.expiresAt,
  });

  factory AppCard.fromJson(Json json) {
    if (json['schema'] != 'app.card.v1') throw FormatException('unsupported card schema ${json['schema']}');
    return AppCard(
      id: _str(json, 'id'),
      kind: _enum(CardKind.values, json['kind']),
      tone: _enum(CardTone.values, json['tone']),
      label: _str(json, 'label'),
      subject: SubjectRef.fromJson(_map(json['subject_ref'])),
      headline: _str(json, 'headline'),
      matterId: _optStr(json, 'matterId'),
      decisionId: _optStr(json, 'decisionId'),
      basisVersion: _optStr(json, 'basisVersion'),
      evidenceSummary: _optStr(json, 'evidenceSummary'),
      source: _optStr(json, 'source'),
      resumeCommand: _optStr(json, 'resume_command'),
      body: _optStr(json, 'body'),
      previousBody: _optStr(json, 'previous_body'),
      soulChange: json['soul_change'] == null ? null : SoulChange.fromJson(_map(json['soul_change'])),
      evidence: _optList(json['evidence'], Evidence.fromJson),
      facts: _optList(json['facts'], Fact.fromJson),
      choices: _optList(json['choices'], CardChoice.fromJson),
      defaultChoice: _optStr(json, 'default_choice'),
      risk: _enum(Risk.values, json['risk']),
      selfStart: json['self_start'] == null ? null : SelfStartAssessment.fromJson(_map(json['self_start'])),
      primary: json['primary'] == null ? null : CardAction.fromJson(_map(json['primary'])),
      primaryNavigation: json['primary_navigation'] == null ? null : CardNavigation.fromJson(_map(json['primary_navigation'])),
      secondary: _list(json['secondary'], CardAction.fromJson),
      progress: json['progress'] == null ? null : Progress.fromJson(_map(json['progress'])),
      runRef: json['run_ref'] == null ? null : RunRef.fromJson(_map(json['run_ref'])),
      person: json['person'] == null ? null : PersonRef.fromJson(_map(json['person'])),
      revisedByUser: json['revised_by_user'] as bool?,
      reviewKind: json['review_kind'] as String?,
      intent: json['intent'] as String?,
      followupAvailable: json['followup_available'] as bool?,
      hideDeliveryRevision: _optInt(json, 'hide_delivery_revision'),
      undo: json['undo'] == null ? null : UndoRef.fromJson(_map(json['undo'])),
      expiresAt: _optStr(json, 'expires_at'),
      updatedAt: _str(json, 'updated_at'),
    );
  }

  final String id;
  final CardKind kind;
  final CardTone tone;
  final String label;
  final SubjectRef subject;
  final String headline;
  /// 仅供跨端定位，决定请求仍然提交原卡号和对应版本。
  final String? matterId, decisionId, basisVersion, evidenceSummary;
  final String? source;
  final String? resumeCommand;
  final String? body;
  final String? previousBody;
  final SoulChange? soulChange;
  final SelfStartAssessment? selfStart;
  final List<Evidence>? evidence;
  final List<Fact>? facts;
  final List<CardChoice>? choices;
  final String? defaultChoice;
  final Risk risk;
  final CardAction? primary;
  final CardNavigation? primaryNavigation;
  final List<CardAction> secondary;
  final Progress? progress;
  final RunRef? runRef;
  final PersonRef? person;
  final bool? revisedByUser;
  final String? reviewKind;

  /// 卡片用途（reply / reminder / task / todo / skill_run / plan / action / queued / acceptance），不随语言变；旧 hub 没有。
  final String? intent;
  final bool? followupAvailable;
  final int? hideDeliveryRevision;
  bool get canHideDelivery => kind == CardKind.delivered && subject.type == SubjectType.handoff && hideDeliveryRevision != null;
  final UndoRef? undo;

  /// 授权卡：到点 agent 自动拒绝。倒计时卡：到点就动手；还没有就是没开始数。
  final String? expiresAt;
  final String updatedAt;

  DateTime get updatedAtTime => DateTime.parse(updatedAt);

  /// coding agent 卡在权限请求上（ADR 2.10）：`subject_ref.type = run` 只用于这种卡，App 主动弹出授权面板。
  /// code agent 的权限请求：玄武任务里的（subject=run），或续聊进你自己会话后 agent 弹的原生授权（intent=session_approval）。
  /// 两种都到点自动拒绝，都要主动弹出授权面板。
  bool get isAgentPermission => kind == CardKind.decide && (subject.type == SubjectType.run || isSessionApproval);

  /// 放权建议卡：「不用了」就是不采纳，不问 Inbox 分拣原因。
  bool get isSuggestion => subject.type == SubjectType.autonomySuggestion || subject.type == SubjectType.ruleSuggestion;

  /// 玄武总结的候选技能（ADR-XW-0101）：不是等你办的事，留下 / 改一下 / 删除 / 稍后。
  bool get isSkillCandidate => subject.type == SubjectType.skillCandidate;

  /// 你在聊天里答应了要去做的事，问要不要记成待办（ADR-XW-0104 §7）：「不用」就是不记。
  bool get isTodoOffer => id.startsWith('todo-offer:');

  /// 正在倒数的动作：数完就做，只能取消。不进对话流，固定在输入框上方；真正露面才开始数。
  bool get isCountdown => intent == 'countdown';

  /// 拒绝时不收集分拣原因：agent 权限请求、建议卡、待办提议与候选技能（「删除」就是不要）；新玄武的卡（intent=confirm）点不做就是不做。
  bool get rejectsWithoutReason => isAgentPermission || isSuggestion || isTodoOffer || isSkillCandidate || isCountdown || intent == 'confirm';

  /// 玄武在跟主人说话，按钮跟在话后面：headline 是它说的整句话，按正文排。
  bool get isSpoken => kind == CardKind.decide && tone == CardTone.xuanwu && (intent == 'subject_question' || intent == 'confirm');

  /// 桌面上直接开的 claude / codex 会话停下来了（ADR 2.11）：跑完了，或在问你。会话里弹的批准不算，那张要点同意。
  bool get isAgentSession => subject.type == SubjectType.agentSession && !isSessionApproval;
  bool get isSessionApproval => intent == 'session_approval';
  CardAction? get sessionSeenAction {
    if (!isAgentSession) return null;
    final seen = secondary.where((action) => action.decision == Decision.approve).firstOrNull;
    // Older hubs expose only the decision primary "知道了".
    return seen ?? (primary?.decision == Decision.approve ? CardAction(label: tr('m.contract.app_contract.1'), decision: Decision.approve) : null);
  }
  /// 待办：你自己要做的事。卡片只是新待办的提醒，不算「等你」；旧 hub 的标签仍带「要你定」，按 id 认。
  bool get isTodo => id.startsWith('todo:');

  /// 「等你」筛选：待办以外的 decide 卡，以及等你验收的交付卡（tone=wait）。
  bool get needsYou => (kind == CardKind.decide && !isTodo) || (kind == CardKind.delivered && tone == CardTone.wait);

  Json toJson() => _compact({
        'schema': 'app.card.v1',
        'id': id,
        'kind': wireName(kind),
        'tone': wireName(tone),
        'label': label,
        'subject_ref': subject.toJson(),
        'headline': headline,
        'matterId': matterId,
        'decisionId': decisionId,
        'basisVersion': basisVersion,
        'evidenceSummary': evidenceSummary,
        'source': source,
        'resume_command': resumeCommand,
        'body': body,
        'previous_body': previousBody,
        'soul_change': soulChange?.toJson(),
        'evidence': evidence?.map((e) => e.toJson()).toList(),
        'facts': facts?.map((e) => e.toJson()).toList(),
        'choices': choices?.map((e) => e.toJson()).toList(),
        'default_choice': defaultChoice,
        'risk': wireName(risk),
        'self_start': selfStart?.toJson(),
        'primary': primary?.toJson(),
        'primary_navigation': primaryNavigation?.toJson(),
        'secondary': secondary.map((e) => e.toJson()).toList(),
        'progress': progress?.toJson(),
        'run_ref': runRef?.toJson(),
        'person': person?.toJson(),
        'revised_by_user': revisedByUser,
        'review_kind': reviewKind,
        'intent': intent,
        'followup_available': followupAvailable,
        'hide_delivery_revision': hideDeliveryRevision,
        'undo': undo?.toJson(),
        'expires_at': expiresAt,
        'updated_at': updatedAt,
      });
}

// ---------------------------------------------------------------------------
// 对话流 app.feed_item.v1 / app.status.v1 / app.feed_page.v1

class FeedLink {
  const FeedLink({required this.label, required this.href});
  factory FeedLink.fromJson(Json json) => FeedLink(label: _str(json, 'label'), href: _str(json, 'href'));

  final String label;
  final String href;

  Json toJson() => {'label': label, 'href': href};
}

sealed class FeedItem {
  const FeedItem({required this.id, required this.at});

  factory FeedItem.fromJson(Json json) => switch (json['type']) {
        'message' => MessageItem(
            id: _str(json, 'id'),
            at: _str(json, 'at'),
            speaker: _enum(Speaker.values, json['role']),
            text: _str(json, 'text'),
            links: _optList(json['links'], FeedLink.fromJson),
            about: json['about'] == null ? null : MessageAbout.fromJson(_map(json['about'])),
            attachments: _optList(json['attachments'], AppAttachment.fromJson) ?? const [],
            tools: _optList(json['tools'], ToolActivity.fromJson) ?? const [],
          ),
        'card' => CardItem(id: _str(json, 'id'), at: _str(json, 'at'), card: AppCard.fromJson(_map(json['card']))),
        'brief' => BriefItem.fromJson(json),
        final other => throw FormatException('unknown feed item type $other'),
      };

  final String id;
  final String at;

  DateTime get atTime => DateTime.parse(at);

  Json toJson();
}

final class MessageItem extends FeedItem {
  const MessageItem({required super.id, required super.at, required this.speaker, required this.text, this.links, this.about, this.attachments = const [], this.tools = const []});

  final Speaker speaker;
  final String text;
  final List<FeedLink>? links;

  /// 用户发言引用的卡片。
  final MessageAbout? about;

  /// 用户随这句话发的图片和文件（2026-11-28），按发送顺序。
  final List<AppAttachment> attachments;

  /// 玄武这次回复调用过的工具（2026-11-30），按调用顺序；折叠显示在回复上方。
  final List<ToolActivity> tools;

  @override
  Json toJson() => _compact({
        'type': 'message',
        'id': id,
        'role': wireName(speaker),
        'text': text,
        'links': links?.map((l) => l.toJson()).toList(),
        'about': about?.toJson(),
        'attachments': attachments.isEmpty ? null : attachments.map((a) => a.toJson()).toList(),
        'tools': tools.isEmpty ? null : tools.map((t) => t.toJson()).toList(),
        'at': at,
      });
}

enum ToolState { running, done, error }

/// 回复里的一次工具调用：只有名字、一句参数摘要和状态，完整参数与输出不进对话。
class ToolActivity {
  const ToolActivity({required this.id, required this.name, required this.label, required this.state});
  factory ToolActivity.fromJson(Json json) => ToolActivity(
        id: _str(json, 'id'),
        name: _str(json, 'name'),
        label: json['label'] is String ? json['label'] as String : '',
        state: _enum(ToolState.values, json['state']),
      );

  final String id;
  final String name;
  final String label;
  final ToolState state;

  ToolActivity withState(ToolState next, {String? label}) =>
      ToolActivity(id: id, name: name, label: this.label.isNotEmpty ? this.label : (label ?? ''), state: next);

  Json toJson() => {'id': id, 'name': name, 'label': label, 'state': wireName(state)};

  @override
  bool operator ==(Object other) =>
      other is ToolActivity && other.id == id && other.name == name && other.label == label && other.state == state;
  @override
  int get hashCode => Object.hash(id, name, label, state);
}

/// 把一条开始 / 结束合进列表：开始时追加，结束时只改状态。
List<ToolActivity> mergeToolActivity(List<ToolActivity> list, ToolActivity tool) {
  final index = list.indexWhere((item) => item.id == tool.id);
  if (index < 0) return [...list, tool];
  return [for (var i = 0; i < list.length; i++) i == index ? list[i].withState(tool.state, label: tool.label) : list[i]];
}

enum AttachmentKind { image, file }

/// 对话附件（app.upload.v1，2026-11-28）：`POST /api/app/uploads` 的返回，也是消息里 attachments 的每一项。
class AppAttachment {
  const AppAttachment({required this.id, required this.kind, required this.name, required this.mime, required this.size});
  factory AppAttachment.fromJson(Json json) => AppAttachment(
        id: _str(json, 'id'),
        kind: _enum(AttachmentKind.values, json['kind']),
        name: _str(json, 'name'),
        mime: _str(json, 'mime'),
        size: (json['size'] as num).toInt(),
      );

  final String id;
  final AttachmentKind kind;
  final String name, mime;
  final int size;

  bool get isImage => kind == AttachmentKind.image;

  /// 内容地址（相对 hub）：需要带设备令牌读取。
  String get contentPath => '/api/app/uploads/${Uri.encodeComponent(id)}/content';

  Json toJson() => {'id': id, 'kind': kind.name, 'name': name, 'mime': mime, 'size': size};
}

/// 一句话最多带几个附件（图片和文件合计），与 hub 一致。
const maxMessageAttachments = 10;

class MessageAbout {
  const MessageAbout({required this.cardId, required this.title});
  factory MessageAbout.fromJson(Json json) => MessageAbout(cardId: _str(json, 'card_id'), title: _str(json, 'title'));

  final String cardId;
  final String title;

  Json toJson() => {'card_id': cardId, 'title': title};
}

final class CardItem extends FeedItem {
  const CardItem({required super.id, required super.at, required this.card});

  final AppCard card;

  @override
  Json toJson() => {'type': 'card', 'id': id, 'card': card.toJson(), 'at': at};
}

final class BriefItem extends FeedItem {
  const BriefItem({required super.id, required super.at, required this.briefId, required this.kind, required this.body, required this.readAt});
  factory BriefItem.fromJson(Json json) => BriefItem(
    id: _str(json, 'id'), at: _str(json, 'at'), briefId: (json['brief_id'] as num).toInt(),
    kind: _enum(BriefKind.values, json['kind']), body: _str(json, 'body'), readAt: _str(json, 'read_at'),
  );
  final int briefId;
  final BriefKind kind;
  final String body;
  final String readAt;

  String get label => switch (kind) {
    BriefKind.morning => tr('m.contract.app_contract.2'), BriefKind.evening => tr('m.contract.app_contract.3'), BriefKind.manual => tr('m.contract.app_contract.4'),
  };

  @override
  Json toJson() => {'type': 'brief', 'id': id, 'brief_id': briefId, 'kind': wireName(kind), 'body': body, 'read_at': readAt, 'at': at};
}

class AppStatus {
  const AppStatus({required this.waiting, required this.running, this.queued, this.todos, this.language, this.stateText, this.subjectsVersion, this.today});
  factory AppStatus.fromJson(Json json) => AppStatus(
        waiting: (json['waiting'] as num).toInt(),
        running: (json['running'] as num).toInt(),
        queued: (json['queued'] as num?)?.toInt(),
        todos: (json['todos'] as num?)?.toInt(),
        language: _optStr(json, 'language'),
        stateText: _optStr(json, 'state_text'),
        subjectsVersion: _optStr(json, 'subjects_version'),
        today: (json['today'] as num?)?.toInt(),
      );

  static const empty = AppStatus(waiting: 0, running: 0);

  final int waiting;
  final int running;
  final int? queued;

  /// 开着的待办数，不算进 [waiting]；旧 hub 没有。
  final int? todos;
  final String? language;
  final String? stateText;
  final String? subjectsVersion;
  final int? today;

  Json toJson() => _compact({'waiting': waiting, 'running': running, 'queued': queued, 'todos': todos, 'language': language, 'state_text': stateText, 'subjects_version': subjectsVersion, 'today': today});
}

/// 逐项解析信息流；新版 hub 增加的卡片类型（旧 App 不认识的枚举值）只跳过那一项，不让整页加载失败。
List<FeedItem> _knownItems(Object? value) {
  if (value == null) return const [];
  if (value is! List) throw FormatException('expected array, got $value');
  final items = <FeedItem>[];
  for (final raw in value) {
    try {
      items.add(FeedItem.fromJson(_map(raw)));
    } on FormatException {
      // 不认识的项跳过；合同与状态条等其它字段仍按严格规则解析。
    }
  }
  return List.unmodifiable(items);
}

class FeedPage {
  const FeedPage({required this.items, required this.status, this.before});
  factory FeedPage.fromJson(Json json) {
    if (json['contract'] != appContract) throw FormatException('unsupported contract ${json['contract']}');
    return FeedPage(
      items: _knownItems(json['items']),
      status: AppStatus.fromJson(_map(json['status'])),
      before: _optStr(json, 'before'),
    );
  }

  final List<FeedItem> items;
  final AppStatus status;
  final String? before;

  Json toJson() => _compact({
        'contract': appContract,
        'status': status.toJson(),
        'items': items.map((i) => i.toJson()).toList(),
        'before': before,
      });
}

// ---------------------------------------------------------------------------
// 实时流 app.stream_event.v1

sealed class StreamEvent {
  const StreamEvent();

  factory StreamEvent.fromJson(Json json) => switch (json['type']) {
        'feed.upsert' => FeedUpsert(FeedItem.fromJson(_map(json['item']))),
        'feed.remove' => FeedRemove(_str(json, 'id')),
        'status' => StatusUpdate(AppStatus.fromJson(_map(json['status']))),
        final other => throw FormatException('unknown stream event $other'),
      };

  Json toJson();
}

final class FeedUpsert extends StreamEvent {
  const FeedUpsert(this.item);
  final FeedItem item;
  @override
  Json toJson() => {'type': 'feed.upsert', 'item': item.toJson()};
}

final class FeedRemove extends StreamEvent {
  const FeedRemove(this.id);
  final String id;
  @override
  Json toJson() => {'type': 'feed.remove', 'id': id};
}

final class StatusUpdate extends StreamEvent {
  const StatusUpdate(this.status);
  final AppStatus status;
  @override
  Json toJson() => {'type': 'status', 'status': status.toJson()};
}

// ---------------------------------------------------------------------------
// 决定 app.card_decision.v1 与握手 app.meta.v1

class SayRequest {
  const SayRequest(this.text, {this.card, this.attachments = const []});
  final String text;
  final AppCard? card;
  final List<AppAttachment> attachments;
  Json toJson() => {
    'text': text,
    if (card case final ref?) 'card_ref': {'id': ref.id, 'updated_at': ref.updatedAt},
    if (attachments.isNotEmpty) 'attachments': [for (final a in attachments) a.id],
  };
}

class HideDeliveryRequest {
  const HideDeliveryRequest({required this.handoffId, required this.expectedUpdatedAt, required this.expectedRevision});
  factory HideDeliveryRequest.fromJson(Json json) => HideDeliveryRequest(
    handoffId: _str(json, 'handoff_id'), expectedRevision: json['expected_revision'] as int, expectedUpdatedAt: _str(json, 'expected_updated_at'),
  );

  final String handoffId;
  final int expectedRevision;
  final String expectedUpdatedAt;
  Json toJson() => {'handoff_id': handoffId, 'expected_revision': expectedRevision, 'expected_updated_at': expectedUpdatedAt};
}

class AppCardShown {
  const AppCardShown(this.expectedUpdatedAt);
  final String? expectedUpdatedAt;
  factory AppCardShown.fromJson(Json json) => AppCardShown(_optStr(json, 'expected_updated_at'));
  Json toJson() => _compact({'expected_updated_at': expectedUpdatedAt});
}

class CardDecisionRequest {
  const CardDecisionRequest({
    required this.decision,
    required this.expectedUpdatedAt,
    this.instruction,
    this.reason,
    this.choiceId,
  });

  final Decision decision;
  final String expectedUpdatedAt;
  final String? instruction;
  final String? reason;
  final String? choiceId;

  Json toJson() => _compact({
        'decision': wireName(decision),
        'instruction': instruction,
        'reason': reason,
        'choice_id': choiceId,
        'expected_updated_at': expectedUpdatedAt,
      });
}

class AppMeta {
  const AppMeta({required this.contract, required this.supportedContracts, required this.serverTime, this.assistantName, this.language});
  factory AppMeta.fromJson(Json json) => AppMeta(
        contract: _str(json, 'contract'),
        supportedContracts: (json['supported_contracts'] as List).cast<String>(),
        serverTime: _str(json, 'server_time'),
        assistantName: json['assistant_name'] as String?,
        language: json['language'] as String?,
      );

  final String contract;
  final List<String> supportedContracts;
  final String serverTime;

  /// 用户给助理起的名字（2026-11-28）；旧 hub 不发时为 null，App 用「玄武」。
  final String? assistantName;

  /// hub 的系统语言（zh-CN / en-US）；旧 hub 不发时为 null。
  final String? language;

  /// App 只说 app.v1；hub 不支持时提示升级 hub。
  bool get compatible => supportedContracts.contains(appContract);
}

class PushTokenRequest {
  const PushTokenRequest(this.token);
  final String? token;
  factory PushTokenRequest.fromJson(Json json) => PushTokenRequest(json['token'] as String?);
  Json toJson() => {'token': token};
}
class PresenceRequest {
  const PresenceRequest(this.online);
  final bool online;
  factory PresenceRequest.fromJson(Json json) => PresenceRequest(json['online']! as bool);
  Json toJson() => {'online': online};
}

class PushTestResult {
  const PushTestResult(this.result);
  factory PushTestResult.fromJson(Json json) => PushTestResult(json['result'] as String);
  final String result;
  Json toJson() => {'result': result};
  String get label => switch (result) {
    'OK' => tr('m.contract.app_contract.5'),
    'NOT_CONFIGURED' => tr('m.contract.app_contract.6'),
    'AUTH_ERROR' => tr('m.contract.app_contract.7'),
    'UNAVAILABLE' => tr('m.contract.app_contract.8'),
    'UNREGISTERED' || 'INVALID_ARGUMENT' => tr('m.contract.app_contract.9'),
    _ => tr('m.contract.app_contract.10'),
  };
}

class PushHealth {
  const PushHealth(this.status, this.lastFailureAt, this.nextAttemptAt);
  final String status;
  final String? lastFailureAt, nextAttemptAt;
  factory PushHealth.fromJson(Json json) => PushHealth(json['status']! as String, json['last_failure_at'] as String?, json['next_attempt_at'] as String?);
  Json toJson() => {'status': status, 'last_failure_at': lastFailureAt, 'next_attempt_at': nextAttemptAt};
  String get label => switch(status) {
    'not_configured' => tr('m.contract.app_contract.11'),
    'pending' => tr('m.contract.app_contract.12'),
    'ready' => tr('m.contract.app_contract.13'),
    'auth_error' => tr('m.contract.app_contract.14'),
    _ => tr('m.contract.app_contract.15'),
  };
}

/// 「我」里的设置（app.settings.v1，ADR-0099 2.7 修订 2026-11-11）。
class ProactiveSettings {
  const ProactiveSettings({
    required this.enabled, required this.waitMinutes, required this.eventDailyLimit,
    required this.eventMinGapMinutes, required this.middayEnabled, required this.middayAt,
  });
  final bool enabled, middayEnabled;
  final int waitMinutes;
  final int? eventDailyLimit, eventMinGapMinutes;
  final String middayAt;
  factory ProactiveSettings.fromJson(Json json) => ProactiveSettings(
    enabled: json['enabled']! as bool,
    waitMinutes: json['wait_minutes']! as int,
    eventDailyLimit: json['event_daily_limit'] as int?,
    eventMinGapMinutes: json['event_min_gap_minutes'] as int?,
    middayEnabled: json['midday_enabled']! as bool,
    middayAt: json['midday_at']! as String,
  );
  Json toJson() => {
    'enabled': enabled, 'wait_minutes': waitMinutes, 'event_daily_limit': eventDailyLimit,
    'event_min_gap_minutes': eventMinGapMinutes, 'midday_enabled': middayEnabled, 'midday_at': middayAt,
  };
}

class AllowedProgram {
  const AllowedProgram(this.program, this.grantedAt);
  final String program, grantedAt;
  factory AllowedProgram.fromJson(Json json) => AllowedProgram(json['program']! as String, json['granted_at']! as String);
  Json toJson() => {'program': program, 'granted_at': grantedAt};
}

/// 会话完成提醒（ADR-0099 2.11 修订 2026-11-16）：立即 / 桌面上 2 分钟没人接再提醒（默认）/ 不推送。
enum SessionNotify {
  immediate('immediate'), unseen('unseen'), off('off');
  const SessionNotify(this.wire);
  final String wire;
  /// 旧 hub 没有这个字段，按默认档处理。
  static SessionNotify parse(Object? value) => values.firstWhere((mode) => mode.wire == value, orElse: () => unseen);
}

class AppSettings {
  const AppSettings(this.proactive, this.hostShellAllowed, {this.sessionNotify = SessionNotify.unseen, this.sessionNotifySupported = true, this.assistantName});
  /// 助理的名字；旧 hub 不发时为 null，「我」里不显示改名。
  final String? assistantName;
  final ProactiveSettings proactive;
  final List<AllowedProgram> hostShellAllowed;
  final SessionNotify sessionNotify;
  /// 旧 hub 不认这个设置时，「我」里不显示这一块。
  final bool sessionNotifySupported;
  factory AppSettings.fromJson(Json json) => AppSettings(
    ProactiveSettings.fromJson(json['proactive']! as Json),
    [for (final item in json['host_shell_allowed']! as List) AllowedProgram.fromJson(item as Json)],
    sessionNotify: SessionNotify.parse(json['session_notify']),
    sessionNotifySupported: json.containsKey('session_notify'),
    assistantName: json['assistant_name'] as String?,
  );
  Json toJson() => {
    if (assistantName != null) 'assistant_name': assistantName,
    'proactive': proactive.toJson(),
    if (sessionNotifySupported) 'session_notify': sessionNotify.wire,
    'host_shell_allowed': [for (final item in hostShellAllowed) item.toJson()],
  };
}

// ---------------------------------------------------------------------------
// 待办（app.todo_list.v1，2026-11-23）：开着的和最近关掉的，GET /api/app/todos。

enum TodoStatus {
  open, done, dismissed;

  static TodoStatus parse(Object? value) => values.firstWhere((s) => s.name == value, orElse: () => throw FormatException('unknown todo status $value'));
}

/// 谁关的：你点的、你回复对方后玄武关的、你跟玄武说办完了；空串是来源不明的旧数据。
enum TodoClosedBy {
  you('you'), reply('reply'), tell('tell'), unknown('');

  const TodoClosedBy(this.wire);
  final String wire;
  static TodoClosedBy parse(Object? value) => values.firstWhere((s) => s.wire == value, orElse: () => unknown);
}

class TodoChat {
  const TodoChat(this.id, this.label, this.source);
  final int id;
  final String label, source;
  factory TodoChat.fromJson(Json json) => TodoChat(json['id']! as int, json['label']! as String, json['source']! as String);
  Json toJson() => {'id': id, 'label': label, 'source': source};
}

class AppTodo {
  const AppTodo({
    required this.id, required this.title, required this.summary, required this.status, required this.createdAt,
    this.closedAt, this.closedBy = TodoClosedBy.unknown, this.closedWhy = '', this.dueAt = '', this.chat,
  });
  final int id;
  final String title, summary, createdAt, closedWhy, dueAt;
  final TodoStatus status;
  final String? closedAt;
  final TodoClosedBy closedBy;
  final TodoChat? chat;

  bool get isOpen => status == TodoStatus.open;
  /// 动态里对应的卡片 id（开着时才有卡）。
  String get cardId => 'todo:$id';
  DateTime get createdAtTime => DateTime.parse(createdAt);
  DateTime? get closedAtTime => closedAt == null ? null : DateTime.parse(closedAt!);

  factory AppTodo.fromJson(Json json) => AppTodo(
    id: json['id']! as int,
    title: json['title']! as String,
    summary: json['summary']! as String,
    status: TodoStatus.parse(json['status']),
    createdAt: json['created_at']! as String,
    closedAt: json['closed_at'] as String?,
    closedBy: TodoClosedBy.parse(json['closed_by']),
    closedWhy: json['closed_why']! as String,
    dueAt: json['due_at']! as String,
    chat: json['chat'] == null ? null : TodoChat.fromJson(json['chat']! as Json),
  );
  Json toJson() => {
    'id': id, 'title': title, 'summary': summary, 'status': status.name, 'created_at': createdAt,
    'closed_at': closedAt, 'closed_by': closedBy.wire, 'closed_why': closedWhy, 'due_at': dueAt, 'chat': chat?.toJson(),
  };
}

/// 输入框打 @ 能点名的一个代码 AI。
class AppAgent {
  const AppAgent({required this.id, required this.name, this.problem});
  final String id, name;

  /// 现在用不了的原因，空就是能用。
  final String? problem;
  factory AppAgent.fromJson(Json json) =>
      AppAgent(id: json['id']! as String, name: json['name']! as String, problem: json['problem'] as String?);
  Json toJson() => {'id': id, 'name': name, 'problem': problem};
}

/// 能 @ 的项目。[note] 是在哪台电脑上。
class AppProject {
  const AppProject({required this.id, this.aliases = const [], this.note = ''});
  final String id, note;
  final List<String> aliases;
  factory AppProject.fromJson(Json json) => AppProject(
    id: json['id']! as String,
    aliases: (json['aliases']! as List).cast<String>(),
    note: json['note']! as String,
  );
  Json toJson() => {'id': id, 'aliases': aliases, 'note': note};
}

class AppAgentList {
  const AppAgentList(this.agents, {this.projects});
  final List<AppAgent> agents;

  /// 老玄武没有这一栏。
  final List<AppProject>? projects;
  factory AppAgentList.fromJson(Json json) => AppAgentList(
    [for (final item in json['agents']! as List) AppAgent.fromJson(item as Json)],
    projects: json['projects'] == null ? null : [for (final item in json['projects']! as List) AppProject.fromJson(item as Json)],
  );
  Json toJson() => {
    'agents': [for (final item in agents) item.toJson()],
    if (projects != null) 'projects': [for (final item in projects!) item.toJson()],
  };
}

class AppTodoList {
  const AppTodoList(this.open, this.closed, this.closedDays);
  final List<AppTodo> open, closed;
  final int closedDays;
  factory AppTodoList.fromJson(Json json) => AppTodoList(
    [for (final item in json['open']! as List) AppTodo.fromJson(item as Json)],
    [for (final item in json['closed']! as List) AppTodo.fromJson(item as Json)],
    json['closed_days']! as int,
  );
  Json toJson() => {
    'open': [for (final item in open) item.toJson()],
    'closed': [for (final item in closed) item.toJson()],
    'closed_days': closedDays,
  };
}

// 看板：手机只能看和挪，不能从这里改正文。
enum IssueStatus { needsUser, doing, queued, triage, done, cancelled }
enum IssueTarget { queued, triage, cancelled }

class AppIssue {
  const AppIssue(this.id, this.title, this.project, this.machine, this.status, this.running, this.note, this.then);
  final int id;
  final String title, project, machine, note;
  final IssueStatus status;
  final bool running;
  final String? then;

  factory AppIssue.fromJson(Json json) => AppIssue(
    json['id'] as int, _str(json, 'title'), _str(json, 'project'), _str(json, 'machine'),
    _enum(IssueStatus.values, json['status']), json['running'] as bool, _str(json, 'note'), _optStr(json, 'then'),
  );

  Json toJson() => {
    'id': id, 'title': title, 'project': project, 'machine': machine,
    'status': wireName(status), 'running': running, 'note': note, 'then': then,
  };
}

class AppIssueList {
  const AppIssueList(this.issues);
  final List<AppIssue> issues;
  factory AppIssueList.fromJson(Json json) => AppIssueList(_list(json['issues'], AppIssue.fromJson));
  Json toJson() => {'issues': issues.map((one) => one.toJson()).toList()};
}

class AppIssueDetail {
  const AppIssueDetail(this.issue, this.version, this.body, this.result, this.commits);
  final AppIssue issue;
  final String version, body, result;
  final List<({String hash, String subject})> commits;

  factory AppIssueDetail.fromJson(Json json) => AppIssueDetail(
    AppIssue.fromJson(_map(json['issue'])), _str(json, 'version'), _str(json, 'body'), _str(json, 'result'),
    _list(json['commits'], (one) => (hash: _str(one, 'hash'), subject: _str(one, 'subject'))),
  );
  Json toJson() => {
    'issue': issue.toJson(), 'version': version, 'body': body, 'result': result,
    'commits': [for (final one in commits) {'hash': one.hash, 'subject': one.subject}],
  };
}

class AppIssueMove {
  const AppIssueMove(this.version, this.to);
  final String version;
  final IssueTarget to;
  factory AppIssueMove.fromJson(Json json) => AppIssueMove(_str(json, 'version'), _enum(IssueTarget.values, json['to']));
  Json toJson() => {'version': version, 'to': wireName(to)};
}
