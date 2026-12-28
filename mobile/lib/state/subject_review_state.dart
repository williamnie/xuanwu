import 'dart:math';

import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../app/providers.dart';
import '../contract/app_subjects.dart';
import '../data/feed_repository.dart';
import '../data/hub_client.dart';
import '../data/subject_repository.dart';
import '../data/thread_decision_guard.dart';
import '../l10n/l10n.dart';

final subjectRepositoryProvider = Provider<SubjectRepository?>((ref) {
  final feed = ref.watch(feedRepositoryProvider);
  return feed is HubFeedRepository ? HubSubjectRepository(feed.client) : null;
});

final subjectCommitsProvider = FutureProvider.autoDispose
    .family<SubjectCommits?, String>((ref, key) {
      return ref.watch(subjectRepositoryProvider)?.commits(key);
    });

final subjectReviewProvider = Provider<SubjectReviewActions?>((ref) {
  final repository = ref.watch(subjectRepositoryProvider);
  final feed = ref.watch(feedRepositoryProvider);
  if (repository == null) return null;
  return SubjectReviewActions(
    repository,
    ThreadDecisionGuard.forReviews(feed),
    () => feed is! HubFeedRepository || feed.online.value,
  );
});

class SubjectReviewActions {
  SubjectReviewActions(this.repository, this.guard, this.online);
  final SubjectRepository repository;
  final ThreadDecisionGuard guard;
  final bool Function() online;
  static final _random = Random.secure();

  Future<String?> pending(String key) async => (await guard.restore())[key];

  Future<SubjectReceipt?> lookup(String key, {String? closeId}) async {
    final id = await pending(key);
    if (id == null || closeId != null && closeId != id) return null;
    final got = closeId == null
        ? await repository.receipt(id)
        : await repository.submit(CloseUnreceived(key, id));
    if (got == null) throw MissingSubjectReceipt(id);
    if ((got.applied || got.state == 'rejected') &&
        got.subjectKey == key &&
        got.requestId == id) {
      await guard.release(key, id);
      return got;
    }
    return null;
  }

  Future<SubjectReceipt?> submit(
    SubjectCommits target,
    String sha,
    List<String> requirements,
    List<String> paths,
    String? baseSha,
  ) => _send(
    target,
    (id) => SubjectReview(
      subjectKey: target.subjectKey,
      version: target.version,
      requestId: id,
      sha: sha,
      requirements: requirements,
      paths: paths,
      baseSha: baseSha,
    ),
  );

  Future<SubjectReceipt?> takeover(SubjectCommits target, String instruction) =>
      _send(target, (id) => SessionFollowup.takeover(target, id, instruction));

  Future<SubjectReceipt?> watch(
    SubjectCommits target,
    String path,
    String base,
    DateTime reportBy,
  ) => _send(
    target,
    (id) => SessionFollowup.watch(
      target,
      id,
      path,
      base,
      reportBy.millisecondsSinceEpoch,
    ),
  );

  Future<SubjectReceipt?> _send(
    SubjectCommits target,
    SessionRequest Function(String) build,
  ) async {
    if (!online()) throw HubRequestFailed(0, tr('m.subject_review.offline'));
    final requestId = List.generate(
      16,
      (_) => _random.nextInt(256).toRadixString(16).padLeft(2, '0'),
    ).join();
    await guard.reserve(target.subjectKey, requestId);
    try {
      final got = await repository.submit(build(requestId));
      if (!got.applied ||
          got.subjectKey != target.subjectKey ||
          got.requestId != requestId) {
        return null;
      }
      await guard.release(target.subjectKey, requestId);
      return got;
    } on HubRequestFailed catch (error) {
      if (error.status >= 400 && error.status < 500 && error.status != 408) {
        await guard.release(target.subjectKey, requestId);
      }
      rethrow;
    }
  }
}
