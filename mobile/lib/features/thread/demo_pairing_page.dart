import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../app/providers.dart';
import '../../design/tokens.g.dart';
import '../../design/widgets.dart';

class DemoPairingPage extends ConsumerWidget {
  const DemoPairingPage({super.key});
  @override
  Widget build(BuildContext context, WidgetRef ref) => Scaffold(
    body: SafeArea(
      child: Center(
        child: Padding(
          padding: const EdgeInsets.all(XwSpace.cardPad),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              const XwOrb(),
              const SizedBox(height: XwSpace.gap),
              const Text('演示配对已失效。连接真实电脑时，需要重新扫码。'),
              const SizedBox(height: XwSpace.gap),
              XwButton(
                label: '重新连接演示',
                expand: false,
                variant: XwButtonVariant.primary,
                onPressed: () {
                  ref.invalidate(feedRepositoryProvider);
                  ref.read(demoPairingExpiredProvider.notifier).set(false);
                },
              ),
            ],
          ),
        ),
      ),
    ),
  );
}
