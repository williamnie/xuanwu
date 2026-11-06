import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../app/providers.dart';
import '../contract/app_contract.dart';
import '../contract/run_contract.dart';
import '../data/run_repository.dart';
import '../data/hub_client.dart';

final runRepositoryProvider = Provider.autoDispose<RunRepository>((ref) {
  ref.watch(appForegroundProvider);
  if (demoMode) return DemoRunRepository();
  final connection = ref.watch(hubConnectionProvider);
  if (connection == null) throw StateError('not paired');
  final client = HubClient(connection);
  ref.onDispose(client.close);
  return HubRunRepository(client);
});
final runTimelineProvider = StreamProvider.autoDispose
    .family<RunTimeline, String>((ref, id) async* {
      if (!ref.watch(appForegroundProvider)) return;
      try {
        yield* ref.watch(runRepositoryProvider).watch(id);
      } on HubUnauthorized {
        if (ref.mounted) {
          await ref.read(hubConnectionProvider.notifier).disconnect();
        }
        rethrow;
      }
    });
final runActionsProvider = Provider.autoDispose.family<RunActions, String>(
  (ref, id) => RunActions(id, (action, body) async {
    try {
      await ref.read(runRepositoryProvider).action(id, action, body);
    } on HubUnauthorized {
      if (ref.mounted) {
        await ref.read(hubConnectionProvider.notifier).disconnect();
      }
      rethrow;
    }
  }),
);

class RunActions {
  RunActions(this.id, this.send);
  final String id;
  final Future<void> Function(String, Json) send;
  Future<void> say(String text, String mode) =>
      send('say', {'text': text, 'mode': mode});
  Future<void> continueWork(String text) => send('continue', {'text': text});
  Future<void> stop() => send('interrupt', {});
  Future<void> leave() => send('leave', {});
  Future<void> retract(String message) =>
      send('messages/${Uri.encodeComponent(message)}/retract', {});
  Future<void> approve(AppCard card, Decision decision) => send(
    'approvals/${Uri.encodeComponent(card.id)}',
    {'decision': wireName(decision), 'expected_updated_at': card.updatedAt},
  );
}
