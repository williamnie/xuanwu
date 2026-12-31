import 'dart:async';

import 'package:flutter/foundation.dart';

import '../design/tokens.g.dart';

import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../app/providers.dart';
import '../contract/app_contract.dart';
import '../data/feed_repository.dart';
import '../data/hub_client.dart';
import '../data/thread_demo_repository.dart';
import '../data/thread_decision_guard.dart';
import 'composer_attachments.dart';
import 'feed_state.dart';
import 's6_subject_state.dart';
import '../l10n/l10n.dart';

extension ThreadCard on AppCard {
  /// 按机器键取事实；旧 hub 没有键时按中文标签取。
  String? fact(String label, {String? key}) =>
      facts?.where((f) => (key != null && f.key == key) || f.label == label).firstOrNull?.value;
  String get shortTitle => fact('短标题', key: 'short_title') ?? headline;
  // 卡片用途优先看 intent（不随 hub 语言变）；旧 hub 没有 intent 时退回中文标签。
  bool get isReplyIntent => intent == 'reply' || (intent == null && label.contains('回复'));
  bool get isReviewIntent => intent == 'review' || (intent == null && label.contains('审查'));
  bool get sendsMessage => primary?.label == '发送' || (isReplyIntent && primary?.decision == Decision.approve);
  String? get destination {
    final explicit = fact('去向', key: 'destination')?.trim();
    if (explicit != null && explicit.isNotEmpty) return explicit;
    if (!isReplyIntent || source == null) return null;
    final value = source!;
    final separator = value.lastIndexOf(' · ');
    final chat = (separator < 0 ? value : value.substring(0, separator)).trim();
    return chat.isEmpty ? null : chat;
  }

  bool offers(Decision decision) => secondary.any((action) => action.decision == decision);
  bool get isReply => sendsMessage || isReplyIntent;

  /// 正文去掉给机器看的尾巴：「## 来源」段、inbox_chat / external_event 编号。
  String? get cleanBody => cleanCardText(body);
  // 低风险提案的改稿可能自动执行，review 的 request_changes 会派发返工。
  // 候选技能改完只是新的候选，不执行任何东西，所以也是说一句就原地改。
  bool get canReviseDraft =>
      offers(Decision.requestChanges) &&
      risk == Risk.high &&
      reviewKind == null &&
      (isSkillCandidate ||
          (subject.type == SubjectType.inboxDecision || subject.type == SubjectType.actionProposal) &&
              (isReplyIntent || isReviewIntent));
  // 旧 hub 会省略空字段。少于三段时，第一段也可能是分支或机器名。
  String? get sessionProject {
    final parts = source?.split(' · ');
    return fact('项目', key: 'project') ?? (parts != null && parts.length == 3 ? parts.first.trim() : null);
  }
  String? get displaySource {
    final raw = source;
    if (isAgentSession) return sessionProject;
    if (raw == null) return null;
    final parts = raw.split(' · ');
    final last = parts.last.trim();
    parts[parts.length - 1] = switch (last.toLowerCase()) {
      'dingtalk' => tr('m.state.thread_state.1'),
      'feishu-user' || 'feishu' => tr('m.state.thread_state.2'),
      'gmail' => 'Gmail',
      'jsonl-file' => tr('m.state.thread_state.3'),
      'wecom' => tr('m.state.thread_state.4'),
      'wechat' => tr('m.state.thread_state.5'),
      'slack' => 'Slack',
      'telegram' => 'Telegram',
      'lark' => 'Lark',
      _ => last,
    };
    return parts.join(' · ');
  }

  String get primaryLabel {
    // 会话里的批准有几种同意法，不能都写成「仅本次」。
    if (isAgentPermission && !isSessionApproval) return tr('m.state.thread_state.6');
    final label = primary?.label ?? tr('m.state.thread_state.7');
    if (isAgentSession) return primaryNavigation?.label ?? tr('m.state.thread_state.8');
    if (sendsMessage || (destination != null && label.startsWith('发到'))) {
      return destination == null ? tr('m.state.thread_state.9') : tr('m.state.thread_state.10', {'destination': destination});
    }
    return label;
  }
}

String? cleanCardText(String? raw) {
  if (raw == null) return null;
  final lines = <String>[];
  for (final line in raw.split('\n')) {
    final t = line.trim();
    if (RegExp(r'^#{1,6}\s*(来源|Sources?)\b').hasMatch(t)) break;
    if (RegExp(r'^[-*]?\s*(external_event|inbox_chat|inbox_decision):\S+$').hasMatch(t)) continue;
    lines.add(line.replaceAll(RegExp(r'[（(](inbox_chat|external_event|inbox_decision):[^）)]*[）)]'), ''));
  }
  final text = lines.join('\n').trim();
  return text.isEmpty ? null : text;
}

class ThreadReceipt {
  ThreadReceipt(this.title, this.body, {DateTime? time}) : at = time ?? DateTime.now();
  final String title;
  final String? body;
  final DateTime at;
}

class ThreadCardNotes {
  String? error, revisionError, choice, undoBody, pendingInstruction, version;
  Decision? failedDecision;
  String? failedReason, failedInstruction;
  bool why = false, later = false, undoConsumed = false;
}

enum InputTarget { global, question, revision }

class QueuedSpeech {
  QueuedSpeech(this.text, this.target, this.card);
  final String text;
  final InputTarget target;
  final AppCard? card;
  String? problem;
}

final threadControllerProvider = Provider<ThreadController>((ref) {
  final repo = ref.watch(feedRepositoryProvider);
  final controller = ThreadController(
    repo,
    ref.read(feedControllerProvider.notifier),
    ref.read(feedControllerProvider),
  );
  ref.listen(feedControllerProvider, (_, next) => controller.receive(next));
  ref.onDispose(controller.dispose);
  return controller;
});

class ThreadController extends ChangeNotifier {
  ThreadController(this.repo, this._feed, this.feed)
      : attachments = ComposerAttachments(repo is AttachmentRepository ? repo as AttachmentRepository : null) {
    attachments.addListener(_changed);
    _connection?.online.addListener(_connectionChanged);
    unawaited(restoreProtection());
    _syncSelection();
  }
  final FeedRepository repo;

  /// 输入框里待发的图片和文件（设计 31 A）。
  final ComposerAttachments attachments;
  DateTime now() => switch (repo) {
    final ThreadDemoRepository demo => demo.now(),
    DemoFeedRepository(:final clock) => clock?.call() ?? DateTime.now(),
    _ => DateTime.now(),
  };
  final FeedController _feed;
  FeedState feed;
  FeedConnectivity? get _connection => repo is FeedConnectivity ? repo as FeedConnectivity : null;
  bool get online => (_connection?.online.value ?? true) && !feed.loading;
  bool _disposed = false, _draining = false;
  final _notes = <String, ThreadCardNotes>{};
  final _completed = <String, String>{};
  final _pinned = <String, AppCard>{};
  final _later = <String>[];
  final _quietLabels = <String>{};
  final _wakeAt = <String, Timer>{};
  final receipts = <ThreadReceipt>[];
  final queued = <QueuedSpeech>[];
  String? selected, busyId, success, status, generalError;
  int errorSeq = 0;

  void _setGeneralError(String message) {
    generalError = message;
    errorSeq++;
  }

  void _setDismissalError(String message) {
    dismissalError = message;
    errorSeq++;
  }

  void clearNoticeErrors() {
    generalError = null;
    dismissalError = null;
  }
  final unknown = <String, String>{};
  final unresolvedRevisions = <String, String>{};
  // 动态 / 对话分开后，输入框默认只对玄武说话；从卡片「改一下」「问玄武」进来才带引用。
  bool editing = false, referenced = false, collapsed = false;
  bool _guard = true, fading = false;
  Timer? _guardTimer;
  String? _displayedVersion;

  void clearInstruction(AppCard card) {
    final n = notes(card.id);
    n.pendingInstruction = null;
    n.error = null;
    n.failedDecision = null;
    setEditing(false);
  }

  ThreadCardNotes notes(String id) => _notes.putIfAbsent(id, ThreadCardNotes.new);

  /// 同一 `decisionId` 的待决卡只保留最新版本，避免多端/重复投影出现重复决定。
  bool isSupersededDecision(AppCard card) {
    final decisionId = cardDecisionId(card);
    if (decisionId == null) return false;
    for (final item in feed.items.whereType<CardItem>()) {
      final other = item.card;
      if (other.id == card.id || other.kind != CardKind.decide) continue;
      if (cardDecisionId(other) != decisionId) continue;
      if (other.updatedAtTime.isAfter(card.updatedAtTime)) return true;
    }
    return false;
  }

  List<AppCard> get cards {
    final live = {
      for (final item in feed.items.reversed.whereType<CardItem>())
        // 桌面会话「在问你」不占置顶大卡，在动态里作为一行显示（见 [questions]）。
        if (item.card.kind == CardKind.decide &&
            !item.card.isAgentSession &&
            !item.card.isCountdown &&
            _completed[item.card.id] != item.card.updatedAt &&
            !_wakeAt.containsKey(item.card.id))
          item.card.id: item.card,
      ..._pinned,
    };
    final byDecision = <String, AppCard>{};
    final ordered = <AppCard>[];
    for (final card in live.values) {
      final decisionId = cardDecisionId(card);
      if (decisionId == null) {
        ordered.add(card);
        continue;
      }
      final prev = byDecision[decisionId];
      if (prev == null || card.updatedAtTime.isAfter(prev.updatedAtTime)) {
        byDecision[decisionId] = card;
      }
    }
    for (final card in live.values) {
      final decisionId = cardDecisionId(card);
      if (decisionId != null && identical(byDecision[decisionId], card)) {
        ordered.add(card);
      }
    }
    return [
      for (final card in ordered)
        if (!_later.contains(card.id) && !_quietLabels.contains(card.label) && !card.isTodo) card,
      // 待办只是提醒，排在要你定的后面。
      for (final card in ordered)
        if (!_later.contains(card.id) && !_quietLabels.contains(card.label) && card.isTodo) card,
      for (final card in ordered)
        if (!_later.contains(card.id) && _quietLabels.contains(card.label)) card,
      for (final id in _later) ?live[id],
    ];
  }

  /// 桌面 claude / codex 会话停下来问你的事：计入「等你」，但只占动态里的一行。
  List<CardItem> get questions => [
    for (final item in feed.items.whereType<CardItem>())
      if (item.card.kind == CardKind.decide && item.card.isAgentSession && !locallyHidden(item)) item,
  ];

  /// 「等你」的件数：待办不算。
  int get waiting => feed.status.subjectsVersion == null
      ? decisions.length + questions.length
      : feed.status.waiting;
  List<AppCard> get decisions => [for (final card in cards) if (!card.isTodo) card];

  AppCard? get current => cards.where((c) => c.id == selected).firstOrNull;
  // 撤销窗口内只改变本机视图；过期后再按原版本提交，不需要跨设备“反向已读”。
  final _pendingHides = <String, FeedItem>{};
  final _sendingHides = <String, FeedItem>{};
  Timer? _hideTimer;
  int get undoCount => _pendingHides.length;
  String? dismissalError;

  bool mayDismiss(FeedItem item) => switch (item) {
    BriefItem() => true,
    // 会话卡（含在问你）只是告知，「先不看」即收起；交付卡需可隐藏且不等你验收。
    CardItem(:final card) => card.isAgentSession
        ? card.sessionSeenAction != null
        : card.kind == CardKind.delivered && !card.needsYou && card.canHideDelivery,
    _ => false,
  };

  bool _sameItem(FeedItem? a, FeedItem b) => switch ((a, b)) {
    (CardItem(card: final x), CardItem(card: final y)) =>
      x.id == y.id &&
          x.kind == y.kind &&
          x.updatedAt == y.updatedAt &&
          x.subject.id == y.subject.id &&
          x.hideDeliveryRevision == y.hideDeliveryRevision,
    (BriefItem(briefId: final x), BriefItem(briefId: final y)) => x == y,
    _ => false,
  };
  bool locallyHidden(FeedItem item) =>
      _sameItem(_pendingHides[item.id], item) || _sameItem(_sendingHides[item.id], item);

  void dismiss(FeedItem item) {
    if (_disposed || !online || !mayDismiss(item) || locallyHidden(item)) return;
    dismissalError = null;
    _pendingHides[item.id] = item;
    _hideTimer?.cancel();
    _hideTimer = Timer(const Duration(seconds: 4), _commitHides);
    _changed();
  }

  void undoDismissals() {
    _hideTimer?.cancel();
    _pendingHides.clear();
    _changed();
  }

  void _commitHides() {
    final items = _pendingHides.values.toList();
    _pendingHides.clear();
    for (final item in items) {
      _sendingHides[item.id] = item;
    }
    _changed();
    for (final item in items) {
      unawaited(_commitHide(item));
    }
  }

  Future<void> _commitHide(FeedItem item) async {
    try {
      if (!feed.items.any((live) => _sameItem(live, item))) return;
      if (!online) throw HubRequestFailed(503, tr('m.state.thread_state.11'));
      switch (item) {
        case BriefItem():
          await _feed.markBriefRead(item);
        case CardItem(:final card):
          if (card.canHideDelivery) {
            await _feed.hideDelivery(card);
          } else {
            await _feed.decide(card, card.sessionSeenAction!.decision);
          }
          if (!_disposed) _feed.removeAcknowledgedCard(item);
        default:
          break;
      }
    } catch (error) {
      if (!_disposed) {
        _setDismissalError(tr('m.state.thread_state.12', {'v': userFacingError(error)}));
      }
    } finally {
      if (identical(_sendingHides[item.id], item)) _sendingHides.remove(item.id);
      _changed();
    }
  }

  bool get locked => busyId != null;
  bool protectionReady = false;
  Future<void> restoreProtection() async {
    try {
      final pending = await ThreadDecisionGuard.forRepository(repo).restore();
      if (_disposed) return;
      for (final id in pending.keys) {
        unknown[id] = tr('m.state.thread_state.13');
      }
      protectionReady = true;
      generalError = null;
    } catch (_) {
      if (_disposed) return;
      _setGeneralError(tr('m.state.thread_state.14'));
    }
    _changed();
  }

  bool get canAct => protectionReady && online && !_guard && !locked;
  void _changed() {
    if (!_disposed) notifyListeners();
  }

  void receive(FeedState next) {
    feed = next;
    _pendingHides.removeWhere((id, hidden) => !next.items.any((live) => _sameItem(live, hidden)));
    if (_pendingHides.isEmpty) _hideTimer?.cancel();
    _syncSelection();
    _changed();
    if (online) unawaited(_drain());
  }

  void _connectionChanged() {
    if (_disposed) return;
    _changed();
    if (online) unawaited(_drain());
  }

  void _syncSelection() {
    final list = cards;
    if (!list.any((c) => c.id == selected)) {
      selected = list.firstOrNull?.id;
      editing = false;
      referenced = false;
      collapsed = false;
    }
    final card = current;
    final key = card == null ? null : '${card.id}/${card.updatedAt}';
    if (_displayedVersion != key) {
      _displayedVersion = key;
      _guardTimer?.cancel();
      _guard = true;
      if (card != null) {
        final n = notes(card.id);
        if (n.version != card.updatedAt) {
          n.version = card.updatedAt;
          n.choice = null;
          n.undoBody = null;
          n.undoConsumed = false;
          n.error = null;
          n.failedDecision = null;
          n.pendingInstruction = null;
        }
        _guardTimer = Timer(const Duration(seconds: 1), () {
          _guard = false;
          _changed();
        });
      }
    }
  }

  void focusDecision(String id) {
    _wakeAt.remove(id)?.cancel();
    select(id);
  }

  void select(String id) {
    if (locked || !cards.any((c) => c.id == id)) return;
    selected = id;
    editing = false;
    referenced = false;
    collapsed = false;
    _syncSelection();
    _changed();
  }

  void setEditing(bool value) {
    editing = value;
    referenced = true;
    _changed();
  }

  void refer(bool value) {
    editing = false;
    referenced = value;
    _changed();
  }

  void toggleReference() {
    if (editing) {
      setEditing(false);
      return;
    }
    referenced = !referenced;
    _changed();
  }

  void toggleCollapsed() {
    collapsed = !collapsed;
    _changed();
  }

  void toggleLater(AppCard card) {
    final n = notes(card.id);
    n.later = !n.later;
    _changed();
  }

  void choose(AppCard card, String id) {
    notes(card.id).choice = id;
    _changed();
  }

  void deferLocal(AppCard card, {Duration? duration, bool quiet = false}) {
    if (locked || unknown.containsKey(card.id)) return;
    notes(card.id).later = false;
    _later.remove(card.id);
    if (duration != null) {
      _wakeAt.remove(card.id)?.cancel();
      _wakeAt[card.id] = Timer(duration, () {
        _wakeAt.remove(card.id);
        _syncSelection();
        _changed();
      });
    } else if (quiet) {
      _quietLabels.add(card.label);
    } else {
      _later.add(card.id);
    }
    selected = null;
    final detail = duration != null
        ? tr('m.state.thread_state.15')
        : quiet
        ? tr('m.state.thread_state.16')
        : tr('m.state.thread_state.17');
    receipts.add(ThreadReceipt('${card.shortTitle} · $detail', null, time: now()));
    _syncSelection();
    _changed();
  }

  Future<FeedPage> _inspect() => (_connection?.inspect() ?? repo.load()).timeout(const Duration(seconds: 15));

  Future<void> act(AppCard card, Decision decision, {String? reason, String? instruction}) async {
    final live = cards.where((c) => c.id == card.id).firstOrNull;
    if (!canAct ||
        live == null ||
        live.updatedAt != card.updatedAt ||
        unknown.containsKey(card.id) ||
        unresolvedRevisions.containsKey(card.id)) {
      return;
    }
    selected = card.id;
    final n = notes(card.id);
    if (decision != card.primary?.decision && !card.offers(decision)) return;
    busyId = card.id;
    _pinned[card.id] = card;
    n.error = null;
    n.failedDecision = null;
    success = null;
    status = decision == Decision.approve && card.isReply ? tr('m.state.thread_state.18') : tr('m.state.thread_state.19');
    _changed();
    try {
      await _feed.decide(
        card,
        decision,
        reason: reason,
        instruction: instruction,
        choiceId: n.choice ?? card.defaultChoice,
        guardDelivery: true,
      );
      if (_disposed) return;
      final title = switch (decision) {
        Decision.approve =>
          card.fact('回执', key: 'receipt') ??
              (card.isAgentSession ? tr('m.state.thread_state.20', {'shortTitle': card.shortTitle}) : card.sendsMessage
                  ? tr('m.state.thread_state.21', {'destination': card.destination})
                  : card.isAgentPermission && !card.isSessionApproval
                  ? tr('m.state.thread_state.22', {'shortTitle': card.shortTitle})
                  : tr('m.state.thread_state.23', {'v': card.primary?.label ?? tr('m.state.thread_state.53'), 'shortTitle': card.shortTitle})),
        Decision.requestChanges =>
          card.reviewKind != null ? tr('m.state.thread_state.24', {'shortTitle': card.shortTitle}) : tr('m.state.thread_state.25', {'shortTitle': card.shortTitle}),
        Decision.reject => switch (reason) {
          'handled' => tr('m.state.thread_state.26', {'shortTitle': card.shortTitle}),
          'ignore' => tr('m.state.thread_state.27', {'v': card.isReply ? tr('m.state.thread_state.54') : tr('m.state.thread_state.55'), 'shortTitle': card.shortTitle}),
          'todo' => tr('m.state.thread_state.28', {'shortTitle': card.shortTitle}),
          _ when card.isSuggestion || card.isTodoOffer => tr('m.state.thread_state.29', {'shortTitle': card.shortTitle}),
          _ => tr('m.state.thread_state.30', {'shortTitle': card.shortTitle}),
        },
        Decision.snooze => tr('m.state.thread_state.31', {'shortTitle': card.shortTitle}),
        _ => tr('m.state.thread_state.32', {'shortTitle': card.shortTitle}),
      };
      success = decision == Decision.approve && card.sendsMessage ? tr('m.state.thread_state.33') : tr('m.state.thread_state.34');
      status = null;
      _changed();
      await Future<void>.delayed(const Duration(milliseconds: 300));
      if (_disposed) return;
      fading = true;
      _changed();
      await Future<void>.delayed(XwMotion.swipeFade);
      if (_disposed) return;
      receipts.add(
        ThreadReceipt(
          title,
          decision == Decision.approve && card.isReply
              ? card.cleanBody
              : decision == Decision.requestChanges
              ? instruction
              : null,
          time: now(),
        ),
      );
      n.pendingInstruction = null;
      _completed[card.id] = card.updatedAt;
    } catch (error) {
      if (_disposed) return;
      // 丢失响应、代理超时等都没有外部送达证明。只读核对，永不自动重放。
      if (deliveryMayBeUnknown(error)) {
        unknown[card.id] = tr('m.state.thread_state.35');
      } else if (error is HubRequestFailed && error.status == 409) {
        // 已在其他端处理或版本已变更：直接刷新最新快照，绝不提供旧版重试发送。
        n.failedDecision = null;
        n.failedReason = null;
        n.failedInstruction = null;
        _pinned.remove(card.id);
        await _refreshAfterConflict(card, error);
      } else {
        n.failedDecision = decision;
        n.failedReason = reason;
        n.failedInstruction = instruction;
        n.error = tr('m.state.thread_state.36', {'v': userFacingError(error)});
      }
      status = null;
    } finally {
      if (!_disposed) {
        busyId = null;
        success = null;
        fading = false;
        if (!unknown.containsKey(card.id)) _pinned.remove(card.id);
        _syncSelection();
        _changed();
      }
    }
  }

  /// 核对本地交付的下一步；这张卡已经交付，不在待决定列表里。
  Future<void> prepareDelivery(AppCard card, String? choiceId) async {
    if (!online || locked || card.kind != CardKind.delivered || card.primary?.decision != Decision.approve) return;
    final live = feed.items.whereType<CardItem>().where((i) => i.card.id == card.id).firstOrNull?.card;
    if (live == null || live.updatedAt != card.updatedAt || live.kind != card.kind) return;
    final choices = live.choices ?? const <CardChoice>[];
    final selected = choiceId ?? (choices.length == 1 ? choices.single.id : null);
    if (choices.isNotEmpty && !choices.any((option) => option.id == selected)) return;
    busyId = card.id;
    _changed();
    try {
      await _feed.decide(card, Decision.approve, choiceId: selected);
    } catch (error) {
      _setGeneralError(userFacingError(error));
    } finally {
      busyId = null;
      _changed();
    }
  }

  Future<void> followup(AppCard card) async {
    if (!canAct || current?.id != card.id || card.followupAvailable != true) return;
    busyId = card.id;
    _changed();
    try {
      await _feed.followup(card);
    } catch (error) {
      _setGeneralError(userFacingError(error));
    } finally {
      if (!_disposed) {
        busyId = null;
        _changed();
      }
    }
  }

  Future<void> check(String id) async {
    if (locked || !online) return;
    busyId = id;
    _changed();
    try {
      final page = await _inspect();
      if (_disposed) return;
      final live = page.items
          .whereType<CardItem>()
          .where((i) => i.card.id == id && i.card.kind == CardKind.decide)
          .firstOrNull;
      if (unknown.containsKey(id)) {
        unknown[id] = live == null ? tr('m.state.thread_state.37') : tr('m.state.thread_state.38');
      } else if (live != null && live.card.updatedAt != unresolvedRevisions[id]) {
        _feed.acceptInspectedCard(live);
        unresolvedRevisions.remove(id);
        notes(id).revisionError = null;
      } else {
        notes(id).revisionError = tr('m.state.thread_state.39');
      }
    } catch (error) {
      if (!_disposed) {
        if (error is HubUnauthorized) _feed.reportUnauthorized(error);
        final message = tr('m.state.thread_state.40', {'v': userFacingError(error)});
        if (unknown.containsKey(id)) {
          unknown[id] = message;
        } else {
          notes(id).revisionError = message;
        }
      }
    } finally {
      if (!_disposed) {
        busyId = null;
        _changed();
      }
    }
  }

  /// 输入框能否发出：有字，或附件都传完了；有附件在传或失败时不能发。
  bool get canSubmitAttachments => attachments.isEmpty || attachments.ready;

  Future<void> submit(String text) async {
    if (!attachments.isEmpty && !editing) return _submitWithAttachments(text);
    final card = referenced ? current : null;
    final target = card == null
        ? InputTarget.global
        : editing ? InputTarget.revision : InputTarget.question;
    final entry = QueuedSpeech(text, target, card);
    if (!online) {
      queued.add(entry);
      _changed();
      return;
    }
    await _speak(entry);
  }

  /// 带附件的一句话：只能在线发，不进离线队列；改稿模式下不带附件（附件只给玄武看，不进草稿）。
  Future<void> _submitWithAttachments(String text) async {
    if (!attachments.ready) {
      _setGeneralError(attachments.failed ? tr('m.state.thread_state.41') : tr('m.state.thread_state.42'));
      _changed();
      throw StateError('attachments not ready');
    }
    if (!online) {
      _setGeneralError(tr('m.state.thread_state.43'));
      _changed();
      throw StateError('offline');
    }
    final card = referenced && !editing ? current : null;
    generalError = null;
    try {
      await _feed.say(text, card: card, attachments: attachments.uploaded);
      attachments.clear();
    } catch (error) {
      _setGeneralError(error is HubRequestFailed ? userFacingError(error) : tr('m.state.thread_state.44'));
      _changed();
      rethrow;
    }
  }

  Future<void> _speak(QueuedSpeech entry) async {
    final card = entry.card;
    if (entry.target != InputTarget.revision || card == null ||
        (!card.canReviseDraft && !card.offers(Decision.requestChanges))) {
      generalError = null;
      try {
        await _feed.say(entry.text, card: card);
      } catch (error) {
        _setGeneralError(error is HubRequestFailed && error.status == 409 ? userFacingError(error) : tr('m.state.thread_state.44'));
        _changed();
        rethrow;
      }
      return;
    }
    final n = notes(card.id);
    if (!card.canReviseDraft) {
      // 返工和可能自动执行的提案只能在主按钮上提交。输入箭头只保存意见。
      n.pendingInstruction = entry.text;
      n.failedDecision = null;
      n.error = null;
      editing = false;
      _changed();
    } else {
      await revise(card, entry.text);
    }
  }

  Future<void> _drain() async {
    if (_draining || !online || queued.isEmpty) return;
    _draining = true;
    try {
      for (final entry in [...queued]) {
        if (_disposed || !online || locked) break;
        if (entry.problem != null) continue;
        final card = entry.card;
        if (entry.target != InputTarget.global &&
            !cards.any((c) => c.id == card?.id && c.updatedAt == card?.updatedAt)) {
          entry.problem = tr('m.state.thread_state.45');
        } else {
          try {
            await _speak(entry);
            queued.remove(entry);
          } catch (_) {
            entry.problem = tr('m.state.thread_state.46');
          }
        }
      }
    } finally {
      _draining = false;
      _changed();
    }
  }

  /// 「为什么现在叫你」：原地展开卡片自带的依据，只列事实，不代玄武作答；要追问走「问玄武」。
  void showWhy(AppCard card) {
    notes(card.id).why = true;
    _changed();
  }

  Future<void> revise(AppCard card, String instruction, {bool exact = false, bool undo = false}) async {
    if (locked ||
        !online ||
        !cards.any((c) => c.id == card.id && c.updatedAt == card.updatedAt) ||
        !card.canReviseDraft ||
        unknown.containsKey(card.id) ||
        unresolvedRevisions.containsKey(card.id)) {
      return;
    }
    final n = notes(card.id);
    n.revisionError = null;
    busyId = card.id;
    _changed();
    try {
      await _feed
          .decide(
            card,
            Decision.requestChanges,
            instruction: exact || undo ? tr('m.state.thread_state.47', {'instruction': instruction}) : instruction,
          )
          .timeout(const Duration(seconds: 30));
      if (_disposed) return;
      unresolvedRevisions[card.id] = card.updatedAt;
      final page = await _inspect();
      if (_disposed) return;
      final live = page.items.whereType<CardItem>().where((i) => i.card.id == card.id).firstOrNull;
      if (live == null || live.card.updatedAt == card.updatedAt) {
        n.revisionError = tr('m.state.thread_state.48');
      } else {
        _feed.acceptInspectedCard(live);
        unresolvedRevisions.remove(card.id);
        n.undoBody = undo ? null : card.body;
        n.undoConsumed = undo;
        status = tr('m.state.thread_state.49');
        if ((exact || undo) && live.card.body != instruction) n.revisionError = tr('m.state.thread_state.50');
      }
    } catch (error) {
      if (_disposed) return;
      if (error is HubRequestFailed && error.status == 409) {
        await _refreshAfterConflict(card, error);
      } else {
        if (error is! HubException) unresolvedRevisions[card.id] = card.updatedAt;
        n.revisionError = unresolvedRevisions.containsKey(card.id)
            ? tr('m.state.thread_state.51')
            : tr('m.state.thread_state.52', {'v': userFacingError(error)});
      }
    } finally {
      if (!_disposed) {
        busyId = null;
        _changed();
      }
    }
  }

  Future<void> _refreshAfterConflict(AppCard card, HubRequestFailed error) async {
    try {
      final page = await _inspect();
      if (_disposed) return;
      _feed.reconcileSnapshot(page);
      final stillThere = page.items.whereType<CardItem>().any((item) => item.card.id == card.id);
      if (!stillThere) {
        _setGeneralError(tr('m.s6.decision_refreshed'));
      } else {
        notes(card.id).error = userFacingError(error);
      }
    } catch (_) {
      if (!_disposed) {
        notes(card.id).error = userFacingError(error);
      }
    }
  }

  @override
  void dispose() {
    _disposed = true;
    attachments.removeListener(_changed);
    attachments.dispose();
    _hideTimer?.cancel();
    _guardTimer?.cancel();
    for (final t in _wakeAt.values) {
      t.cancel();
    }
    _connection?.online.removeListener(_connectionChanged);
    super.dispose();
  }
}
