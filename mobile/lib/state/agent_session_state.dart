import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../app/providers.dart';
import '../contract/agent_session_contract.dart';
import '../data/agent_session_repository.dart';
import '../data/hub_client.dart';
import 'foreground_stream.dart';

/// Injected in screenshot tests; read at build time so production uses current time.
final sessionCardClockProvider = Provider<DateTime Function()>((ref) => DateTime.now);

final agentSessionRepositoryProvider = Provider.autoDispose<AgentSessionRepository>((ref) {
  if (demoMode) return DemoAgentSessionRepository();
  final connection = ref.watch(hubConnectionProvider);
  if (connection == null) throw StateError('not paired');
  final client = HubClient(connection);
  ref.onDispose(client.close);
  return HubAgentSessionRepository(client);
});

/// 前台时才拉；配对失效时断开，回到配对页。
final agentSessionProvider = StreamProvider.autoDispose
    .family<AgentSession, String>((ref, id) {
      final repo = ref.watch(agentSessionRepositoryProvider);
      return foregroundStream(ref, () => repo.watch(id));
    });

/// 独立「会话」页按需拉取最近电脑会话列表。
final recentAgentSessionsProvider =
    FutureProvider.autoDispose<List<AgentSessionSummary>>((ref) {
      final repo = ref.watch(agentSessionRepositoryProvider);
      return repo.listRecent();
    });
