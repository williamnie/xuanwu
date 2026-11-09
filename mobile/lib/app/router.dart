import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../contract/app_contract.dart';
import '../design/widgets.dart';
import '../features/feed/conversation_screen.dart';
import '../features/me/me_page.dart';
import '../features/pairing/pair_page.dart';
import '../features/run/run_page.dart';
import '../features/session/agent_session_page.dart';
import '../features/thread/thread_screen.dart';
import '../features/thread/demo_pairing_page.dart';
import '../state/feed_state.dart';
import 'providers.dart';

const threadHomeRouteName = 'thread-home';

/// 路由很少：App 只有一条对话（/），其余是从对话里进去的子页面。
final routerProvider = Provider<GoRouter>((ref) {
  final router = GoRouter(
    initialLocation: '/',
    redirect: (context, state) {
      if (demoMode) {
        final expired = ref.read(demoPairingExpiredProvider);
        if (expired && state.matchedLocation != '/pair') return '/pair';
        if (!expired && state.matchedLocation == '/pair') return '/';
        return null;
      }
      final paired = ref.read(hubConnectionProvider) != null;
      final pairing = state.matchedLocation == '/pair';
      if (!paired && !pairing) return '/pair';
      if (paired && pairing) return '/';
      return null;
    },
    routes: [
      GoRoute(
        path: '/',
        name: threadHomeRouteName,
        builder: (_, state) {
          final target = state.uri.queryParameters['card'];
          if (state.uri.path == '/' && target != null && target.isNotEmpty) return _NotificationTarget(id: target);
          return ThreadScreen(initialCardId: state.uri.queryParameters['focus']);
        },
        routes: [
          GoRoute(path: 'card/:id', builder: (_, state) => ConversationScreen(targetCardId: state.pathParameters['id'])),
        ],
      ),
      GoRoute(path: '/pair', builder: (context, state) => demoMode ? const DemoPairingPage() : const PairPage()),
      GoRoute(path: '/me', builder: (context, state) => const MePage()),
      GoRoute(path: '/run/:id', builder: (context, state) => RunPage(runId: state.pathParameters['id']!)),
      GoRoute(path: '/session/:id', builder: (context, state) => AgentSessionPage(sessionId: state.pathParameters['id']!, focusReply: state.uri.queryParameters['reply'] == '1')),
    ],
  );
  if (demoMode) ref.listen(demoPairingExpiredProvider, (_, _) => router.refresh());
  ref.listen(hubConnectionProvider, (_, _) => router.refresh());
  ref.onDispose(router.dispose);
  return router;
});

/// 老推送只带卡片 ID。首批快照可用后解析一次；之后的 remove 不应打断刚写入的回执。
class _NotificationTarget extends ConsumerWidget {
  const _NotificationTarget({required this.id});
  final String id;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final feed = ref.watch(feedControllerProvider);
    if (!feed.loading) {
      WidgetsBinding.instance.addPostFrameCallback((_) {
        if (!context.mounted) return;
        final router = GoRouter.of(context);
        if (router.state.uri.queryParameters['card'] != id) return;
        final card = ref.read(feedControllerProvider).items.whereType<CardItem>()
            .where((item) => item.card.id == id).firstOrNull?.card;
        final path = card != null && card.kind == CardKind.decide && !card.isAgentSession
            ? Uri(path: '/', queryParameters: {'focus': id})
            : Uri(pathSegments: ['', 'card', id]);
        router.go(path.toString());
      });
    }
    return const Scaffold(body: Center(child: XwOrb()));
  }
}
