import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../design/theme.dart';
import '../contract/app_contract.dart';
import '../design/tokens.g.dart';
import '../design/widgets.dart';
import '../features/issues/issue_board.dart';
import '../features/me/me_page.dart';
import '../features/pairing/pair_page.dart';
import '../features/run/run_page.dart';
import '../features/session/agent_session_page.dart';
import '../features/session/agent_sessions_page.dart';
import '../features/thread/demo_pairing_page.dart';
import '../features/thread/thread_screen.dart';
import 'providers.dart';
import '../l10n/l10n.dart';

const threadHomeRouteName = 'thread-home';

final _pairedProvider = Provider<bool>(
  (ref) => demoMode
      ? !ref.watch(demoPairingExpiredProvider)
      : ref.watch(hubConnectionProvider) != null,
);

String cardNotificationLocation(String id) {
  // 新玄武说了句话，没有对应的卡，直接看对话。
  if (id == 'chat') return '/?pane=chat';
  if (id.startsWith(agentSessionCardPrefix)) {
    final key = id.substring(agentSessionCardPrefix.length);
    if (RegExp(r'^(?:(?:claude|codex):[a-zA-Z0-9._:-]{1,200}|session:[0-9a-f]{64})$').hasMatch(key)) {
      return '/session/${Uri.encodeComponent(key)}';
    }
  }
  return Uri(path: '/', queryParameters: {'focus': id}).toString();
}

final routerProvider = Provider<GoRouter>((ref) {
  final router = GoRouter(
    initialLocation: ref.read(_pairedProvider) ? '/' : '/pair',
    redirect: (context, state) {
      final path = state.uri.path;
      if (!ref.read(_pairedProvider)) {
        // 扫码页的下一层始终是未连接首页；系统返回可以退出扫码。
        if (path == '/pair' || (path == '/' && !state.uri.hasQuery)) {
          return null;
        }
        return '/pair';
      }
      if (path == '/pair') return '/';
      final focus = state.uri.queryParameters['focus'];
      if (path == '/' && focus != null && focus.startsWith(agentSessionCardPrefix)) {
        final destination = cardNotificationLocation(focus);
        if (destination.startsWith('/session/')) return destination;
      }
      final legacyCard = state.uri.queryParameters['card'];
      if (path == '/' && legacyCard != null && legacyCard.isNotEmpty) {
        return cardNotificationLocation(legacyCard);
      }
      return null;
    },
    routes: [
      GoRoute(
        path: '/',
        name: threadHomeRouteName,
        builder: (_, state) => Consumer(
          builder: (_, ref, _) {
            if (!ref.watch(_pairedProvider)) return const _UnpairedHome();
            return ThreadScreen(
              initialCardId: state.uri.queryParameters['focus'],
              openedSessionId: state.uri.pathSegments.firstOrNull == 'session'
                  ? state.uri.pathSegments.elementAtOrNull(1) : null,
              openChat: state.uri.queryParameters['pane'] == 'chat',
              reviseOnFocus: state.uri.queryParameters['revise'] == '1',
              focusRequest: state.extra is int ? state.extra as int : null,
            );
          },
        ),
        routes: [
          GoRoute(
            path: 'card/:id',
            redirect: (_, state) => cardNotificationLocation(state.pathParameters['id']!),
          ),
          GoRoute(
            path: 'pair',
            builder: (_, _) =>
                demoMode ? const DemoPairingPage() : const PairPage(),
          ),
          GoRoute(path: 'issues', builder: (_, _) => const IssueBoard()),
          GoRoute(path: 'me', builder: (_, _) => const MePage()),
          GoRoute(
            path: 'run/:id',
            builder: (_, state) => RunPage(runId: state.pathParameters['id']!),
          ),
          GoRoute(
            path: 'sessions',
            builder: (_, _) => const AgentSessionsPage(),
          ),
          GoRoute(
            path: 'session/:id',
            builder: (_, state) => AgentSessionPage(
              sessionId: state.pathParameters['id']!,
              focusReply: state.uri.queryParameters['reply'] == '1',
            ),
          ),
        ],
      ),
    ],
  );
  ref.listen(_pairedProvider, (_, paired) {
    if (paired) {
      router.refresh();
    } else {
      router.go('/pair');
    }
  });
  ref.onDispose(router.dispose);
  return router;
});

/// 不订阅 feed 或对话状态，解除配对后不可从上一台电脑读到任何内容。
class _UnpairedHome extends StatelessWidget {
  const _UnpairedHome();

  @override
  Widget build(BuildContext context) {
    final p = context.xw;
    return Scaffold(
      body: SafeArea(
        child: Padding(
          padding: const EdgeInsets.all(XwSpace.cardPad),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Row(
                children: [
                  const XwOrb(),
                  const SizedBox(width: XwSpace.gap),
                  Text(
                    tr('m.app.router.1'),
                    style: xwText(
                      XwText.h,
                      weight: FontWeight.w800,
                      color: p.tx,
                    ),
                  ),
                ],
              ),
              const Spacer(),
              Text(
                tr('m.app.router.2'),
                style: xwText(XwText.h, weight: FontWeight.w700, color: p.tx),
              ),
              const SizedBox(height: XwSpace.gap),
              XwButton(
                label: demoMode ? tr('m.app.router.3') : tr('m.app.router.4'),
                expand: false,
                variant: XwButtonVariant.primary,
                onPressed: () => context.go('/pair'),
              ),
              const Spacer(),
            ],
          ),
        ),
      ),
    );
  }
}
