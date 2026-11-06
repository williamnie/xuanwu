import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../design/theme.dart';
import 'router.dart';

class XuanwuApp extends ConsumerWidget {
  const XuanwuApp({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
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
