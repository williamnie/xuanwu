import 'dart:math';

import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../app/providers.dart';
import '../contract/app_contract.dart';
import '../data/feed_repository.dart';
import '../data/hub_client.dart';
import '../data/s6_subject_repository.dart';
import '../data/thread_decision_guard.dart';
import '../l10n/l10n.dart';
import 'feed_state.dart';

/// 只有普通可关闭的 Agent 会话提醒才允许纠正；正式审批和未知回执绝不能隐藏。
bool canCorrectSessionCard(AppCard card) =>
    card.isAgentSession &&
    card.kind == CardKind.decide &&
    card.tone == CardTone.wait &&
    card.intent == null &&
    card.primary == null &&
    card.sessionSeenAction != null &&
    RegExp(r'^session:[a-f0-9]{64}$').hasMatch(card.subject.id) &&
    card.id == 'agent_session:${card.subject.id}';

String? _nonEmpty(String? raw) {
  final value = raw?.trim();
  return value == null || value.isEmpty ? null : value;
}

String? _cardFactByKey(AppCard card, List<String> keys) {
  for (final fact in card.facts ?? const <Fact>[]) {
    if (fact.key != null && keys.contains(fact.key)) {
      final value = fact.value.trim();
      if (value.isNotEmpty) return value;
    }
  }
  return null;
}

/// 新中枢在卡片顶层发决定编号和摘要，旧中枢可能放在 facts 里。
String? cardDecisionId(AppCard card) =>
    _nonEmpty(card.decisionId) ?? _cardFactByKey(card, const ['decision_id', 'decisionId']);

String? cardEvidenceSummary(AppCard card) =>
    _nonEmpty(card.evidenceSummary) ?? _cardFactByKey(card, const ['evidence_summary', 'evidenceSummary']);

FeedRepository? _maybeFeedRepository(Ref ref) {
  try {
    return ref.watch(feedRepositoryProvider);
  } catch (_) {
    return null;
  }
}

final s6SubjectRepositoryProvider = Provider<S6SubjectRepository?>((ref) {
  final feed = _maybeFeedRepository(ref);
  return feed is HubFeedRepository ? S6SubjectRepository(feed.client) : null;
});

final unknownActionsProvider = FutureProvider.autoDispose<List<UnknownActionRow>>((ref) async {
  final repo = ref.watch(s6SubjectRepositoryProvider);
  if (repo == null) return const [];
  final version = ref.watch(
    feedControllerProvider.select((state) => state.status.subjectsVersion),
  );
  if (version == null) return const [];
  try {
    return await repo.unknownActions();
  } on HubRequestFailed catch (error) {
    if (error.status == 400 || error.status == 404) return const [];
    rethrow;
  }
});

final sessionCorrectionsProvider = FutureProvider.autoDispose<List<SessionCorrectionRow>>((ref) async {
  final repo = ref.watch(s6SubjectRepositoryProvider);
  if (repo == null) return const [];
  final version = ref.watch(
    feedControllerProvider.select((state) => state.status.subjectsVersion),
  );
  if (version == null) return const [];
  try {
    return await repo.sessionCorrections();
  } on HubRequestFailed catch (error) {
    if (error.status == 400 || error.status == 404) return const [];
    rethrow;
  }
});

final s6SubjectActionsProvider = Provider<S6SubjectActions?>((ref) {
  final repo = ref.watch(s6SubjectRepositoryProvider);
  final feed = _maybeFeedRepository(ref);
  if (repo == null || feed == null) return null;
  return S6SubjectActions(
    repo,
    ThreadDecisionGuard.forReviews(feed),
    online: () => feed is! HubFeedRepository || feed.online.value,
    onMutated: () {
      ref.invalidate(unknownActionsProvider);
      ref.invalidate(sessionCorrectionsProvider);
    },
  );
});

class S6SubjectActions {
  S6SubjectActions(
    this.repository,
    this.guard, {
    this.online,
    this.onMutated,
  });

  final S6SubjectRepository repository;
  final ThreadDecisionGuard guard;
  final bool Function()? online;
  final void Function()? onMutated;
  static final _random = Random.secure();

  String _guardKey(String subjectKey) => 's6-subject:$subjectKey';

  Future<String?> pending(String subjectKey) async =>
      (await guard.restore())[_guardKey(subjectKey)];

  /// true 已受理，false 确认未受理，null 仍需核对。
  Future<bool?> lookup(String subjectKey, {String? closeId}) async {
    final id = await pending(subjectKey);
    if (id == null || (closeId != null && closeId != id)) return null;
    final got = closeId == null
        ? await repository.receipt(id)
        : await repository.closeUnreceived(subjectKey, id);
    if (got == null) throw MissingSubjectReceipt(id);
    if (got['requestId'] != id ||
        got['subjectKey'] != subjectKey ||
        !const {'applied', 'rejected'}.contains(got['state'])) {
      return null;
    }
    await guard.release(_guardKey(subjectKey), id);
    if (got['state'] == 'applied') onMutated?.call();
    return got['state'] == 'applied';
  }

  Future<bool> ackUnknown(
    String subjectKey,
    String version,
    UnknownActionDisposition reason,
  ) => _send(
    subjectKey,
    (requestId) => repository.ackUnknown(subjectKey, version, requestId, reason),
  );

  Future<bool> correctSession(
    String subjectKey,
    String version,
    SessionCorrectionReason reason,
  ) => _send(
    subjectKey,
    (requestId) => repository.correctSession(subjectKey, version, requestId, reason),
  );

  Future<bool> _send(
    String subjectKey,
    Future<Json> Function(String requestId) request,
  ) async {
    if (online?.call() == false) {
      throw HubRequestFailed(0, tr('m.subject_review.offline'));
    }
    final id = List.generate(
      16,
      (_) => _random.nextInt(256).toRadixString(16).padLeft(2, '0'),
    ).join();
    await guard.reserve(_guardKey(subjectKey), id);
    try {
      final got = await request(id);
      if (got['requestId'] != id ||
          got['subjectKey'] != subjectKey ||
          got['state'] != 'applied') {
        return false;
      }
      await guard.release(_guardKey(subjectKey), id);
      onMutated?.call();
      return true;
    } on HubRequestFailed catch (error) {
      if (error.status >= 400 && error.status < 500 && error.status != 408) {
        await guard.release(_guardKey(subjectKey), id);
      }
      rethrow;
    }
  }
}
