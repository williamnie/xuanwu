import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../features/feed/conversation_screen.dart';
import '../features/me/me_page.dart';
import '../features/pairing/pair_page.dart';
import '../features/run/run_page.dart';
import '../features/session/agent_session_page.dart';
import 'providers.dart';

/// 路由很少：App 只有一条对话（/），其余是从对话里进去的子页面。
final routerProvider = Provider<GoRouter>((ref) {
  final router = GoRouter(
    initialLocation: '/',
    redirect: (context, state) {
      if (demoMode) return null;
      final paired = ref.read(hubConnectionProvider) != null;
      final pairing = state.matchedLocation == '/pair';
      if (!paired && !pairing) return '/pair';
      if (paired && pairing) return '/';
      return null;
    },
    routes: [
      GoRoute(path: '/', builder: (context, state) => ConversationScreen(targetCardId: state.uri.queryParameters['card'])),
      GoRoute(path: '/pair', builder: (context, state) => const PairPage()),
      GoRoute(path: '/me', builder: (context, state) => const MePage()),
      GoRoute(path: '/run/:id', builder: (context, state) => RunPage(runId: state.pathParameters['id']!)),
      GoRoute(path: '/session/:id', builder: (context, state) => AgentSessionPage(sessionId: state.pathParameters['id']!, focusReply: state.uri.queryParameters['reply'] == '1')),
    ],
  );
  ref.listen(hubConnectionProvider, (_, _) => router.refresh());
  ref.onDispose(router.dispose);
  return router;
});
