import '../state/draft_notification.dart';
import '../state/push_state.dart';
import '../state/share_inbox.dart';
import '../state/theme_mode_state.dart';
import 'providers.dart';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../design/theme.dart';
import '../features/approval/approval_sheet.dart';
import '../features/notifications/foreground_notice_banner.dart';
import 'router.dart';
import '../l10n/l10n.dart';

class XuanwuApp extends ConsumerStatefulWidget {
  const XuanwuApp({super.key});

  @override
  ConsumerState<XuanwuApp> createState() => _XuanwuAppState();
}

class _XuanwuAppState extends ConsumerState<XuanwuApp>
    with WidgetsBindingObserver {
  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    super.dispose();
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    ref.read(appForegroundProvider.notifier).lifecycle(state);
  }

  @override
  Widget build(BuildContext context) {
    ref.watch(pushControllerProvider);
    ref.watch(draftNotificationBridgeProvider);
    ref.watch(shareInboxProvider);
    final router = ref.watch(routerProvider);
    // 换语言时整棵界面按新语言重建（文案在 build 时用 tr() 取）。
    return ValueListenableBuilder<String>(
      valueListenable: appLanguage,
      builder: (context, language, _) => MaterialApp.router(
        key: ValueKey(language),
        title: tr('m.app.app.1'),
        debugShowCheckedModeBanner: false,
        theme: buildXwTheme(Brightness.light),
        darkTheme: buildXwTheme(Brightness.dark),
        themeMode: ref.watch(themeModeProvider),
        routerConfig: router,
        // coding agent 的权限请求在任何页面都主动弹出（ADR 2.10）。
        builder: (context, child) => ForegroundNoticeBanner(
          child: ApprovalGate(
            router: router,
            child: child ?? const SizedBox.shrink(),
          ),
        ),
      ),
    );
  }
}
