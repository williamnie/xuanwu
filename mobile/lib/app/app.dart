import '../state/push_state.dart';
import 'providers.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../design/theme.dart';
import 'router.dart';

class XuanwuApp extends ConsumerStatefulWidget {
  const XuanwuApp({super.key});

  @override
  ConsumerState<XuanwuApp> createState() => _XuanwuAppState();
}
class _XuanwuAppState extends ConsumerState<XuanwuApp> with WidgetsBindingObserver {
  @override
  void initState() { super.initState(); WidgetsBinding.instance.addObserver(this); }
  @override
  void dispose() { WidgetsBinding.instance.removeObserver(this); super.dispose(); }
  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    ref.read(appForegroundProvider.notifier).set(state == AppLifecycleState.resumed);
  }
  @override
  Widget build(BuildContext context) {
    ref.watch(pushControllerProvider);
    return MaterialApp.router(
      title: '玄武',
      debugShowCheckedModeBanner: false,
      theme: buildXwTheme(Brightness.light),
      darkTheme: buildXwTheme(Brightness.dark),
      themeMode: ThemeMode.system,
      routerConfig: ref.watch(routerProvider),
    );
  }
}
