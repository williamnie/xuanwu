import 'dart:async';

import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../app/providers.dart';
import '../contract/app_contract.dart';
import '../data/hub_client.dart';
import '../l10n/l10n.dart';

final issueClientProvider = Provider.autoDispose<HubClient?>((ref) {
  final connection = ref.watch(hubConnectionProvider);
  if (connection == null) return null;
  final client = HubClient(connection);
  ref.onDispose(client.close);
  return client;
});

const _timeout = Duration(seconds: 15);

Future<Json> _request(Ref ref, HubClient client, String path, [AppIssueMove? move]) async {
  try {
    if (move == null) return await client.getJson(path, timeout: _timeout);
    return await client
        .postJson(
          path,
          move.toJson(),
          failureMessage: (code, body) => (code == 409 ? hubBusinessMessage(body) : null) ?? hubFailureMessage(code, body),
        )
        .timeout(_timeout);
  } on HubUnauthorized {
    if (ref.mounted && identical(client.connection, ref.read(hubConnectionProvider))) {
      await ref.read(hubConnectionProvider.notifier).disconnect();
    }
    rethrow;
  }
}

// 首页只用列表探一次。老玄武或没装插件时没有入口，断网仍能进来刷新。
final issueListProvider = FutureProvider.autoDispose<AppIssueList?>((ref) async {
  final client = ref.watch(issueClientProvider);
  if (client == null) return null;
  try {
    return AppIssueList.fromJson(await _request(ref, client, '/api/app/issues'));
  } on HubRequestFailed catch (e) {
    if (e.status == 404) return null;
    rethrow;
  }
}, retry: (_, _) => null);

final issueDetailProvider = FutureProvider.autoDispose.family<AppIssueDetail, int>((ref, id) async {
  final client = ref.watch(issueClientProvider)!;
  try {
    return AppIssueDetail.fromJson(await _request(ref, client, '/api/app/issues/$id'));
  } on HubRequestFailed catch (e) {
    if (ref.mounted && e.status == 404) ref.invalidate(issueListProvider);
    rethrow;
  }
}, retry: (_, _) => null);

// 看板不在信息流里，只在打开时刷新。倒数结束、电脑上挪动、活做完，都以新列表为准。
final boardRefreshProvider = Provider.autoDispose<void>((ref) {
  if (!ref.watch(appForegroundProvider)) return;
  void refresh() {
    final list = ref.read(issueListProvider);
    if (!list.isLoading && (list.hasError || list.value != null)) ref.invalidate(issueListProvider);
  }

  final timer = Timer.periodic(const Duration(seconds: 5), (_) => refresh());
  ref.onDispose(timer.cancel);
});

final issueMoveProvider = NotifierProvider.autoDispose<IssueMoveController, AsyncValue<void>>(IssueMoveController.new);

class IssueMoveController extends Notifier<AsyncValue<void>> {
  @override
  AsyncValue<void> build() {
    ref.watch(issueClientProvider);
    return const AsyncData(null);
  }

  Future<bool> move(AppIssueDetail detail, IssueTarget target) async {
    final client = ref.read(issueClientProvider);
    if (client == null || state.isLoading || state.hasError) return false;
    state = const AsyncLoading();
    try {
      final reply = await _request(ref, client, '/api/app/issues/${detail.issue.id}/move', AppIssueMove(detail.version, target));
      if (reply['ok'] != true) throw const FormatException('missing move receipt');
      if (!ref.mounted) return false;
      state = const AsyncData(null);
      return true;
    } catch (error, stack) {
      // 请求发出后断线或超时，不知道远端是否真停了，不能按成功退回列表。
      final uncertain = detail.issue.running && error is! HubUnauthorized &&
          (error is! HubRequestFailed || error.status >= 500 || error.status == 408);
      if (ref.mounted) {
        state = AsyncError(uncertain ? HubRequestFailed(0, tr('m.board.stop_unknown')) : error, stack);
      }
      return false;
    } finally {
      if (ref.mounted) ref.invalidate(issueListProvider);
    }
  }
}
