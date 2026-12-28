import 'dart:math';

import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../app/providers.dart';
import '../contract/app_contract.dart';
import '../contract/owner_todos.dart';
import '../data/feed_repository.dart';
import '../data/hub_client.dart';
import '../data/owner_todo_repository.dart';
import '../data/thread_decision_guard.dart';
import '../l10n/l10n.dart';
import 'feed_state.dart';

final ownerTodoRepositoryProvider = Provider<OwnerTodoRepository?>((ref) {
  final feed = ref.watch(feedRepositoryProvider);
  return feed is HubFeedRepository ? OwnerTodoRepository(feed.client) : null;
});

final ownerTodoListProvider = FutureProvider.autoDispose
    .family<OwnerTodoList?, String>((ref, view) async {
      final version = ref.watch(
        feedControllerProvider.select((state) => state.status.subjectsVersion),
      );
      if (version == null) return null;
      return ref.watch(ownerTodoRepositoryProvider)?.load(view);
    });

final ownerTodoActionsProvider = Provider<OwnerTodoActions?>((ref) {
  final repo = ref.watch(ownerTodoRepositoryProvider);
  final feed = ref.watch(feedRepositoryProvider);
  return repo == null
      ? null
      : OwnerTodoActions(repo, ThreadDecisionGuard.forReviews(feed),
          online: () => feed is! HubFeedRepository || feed.online.value);
});

class OwnerTodoActions {
  OwnerTodoActions(this.repository, this.guard, {this.online});
  final OwnerTodoRepository repository;
  final ThreadDecisionGuard guard;
  final bool Function()? online;
  static final _random = Random.secure();
  String _key(String key) => 'owner-todo:$key';
  Future<String?> pending(String key) async =>
      (await guard.restore())[_key(key)];

  /// true 已受理，false 确认未受理，null 仍需核对。
  Future<bool?> lookup(String key, {String? closeId}) async {
    final id = await pending(key);
    if (id == null || closeId != null && closeId != id) return null;
    final got = closeId == null
        ? await repository.receipt(id)
        : await repository.closeUnreceived(key, id);
    if (got == null) throw MissingSubjectReceipt(id);
    if (got['requestId'] != id || got['subjectKey'] != key ||
        !const {'applied', 'rejected'}.contains(got['state'])) {
      return null;
    }
    await guard.release(_key(key), id);
    return got['state'] == 'applied';
  }

  Future<bool> change(String key, String version, Json patch) async {
    return _send(key, idOperation: (id) => repository.send(key, version, id, patch));
  }

  Future<bool> snooze(String key, String version, int? until) =>
      _send(key, idOperation: (id) => repository.snooze(key, version, id, until));

  Future<bool> _send(String key, {required Future<Json> Function(String) idOperation}) async {
    if (online?.call() == false) throw HubRequestFailed(0, tr('m.subject_review.offline'));
    final id = List.generate(
      16,
      (_) => _random.nextInt(256).toRadixString(16).padLeft(2, '0'),
    ).join();
    await guard.reserve(_key(key), id);
    try {
      final got = await idOperation(id);
      if (got['requestId'] != id ||
          got['subjectKey'] != key ||
          got['state'] != 'applied') {
        return false;
      }
      await guard.release(_key(key), id);
      return true;
    } on HubRequestFailed catch (error) {
      if (error.status >= 400 && error.status < 500 && error.status != 408) {
        await guard.release(_key(key), id);
      }
      rethrow;
    }
  }
}
