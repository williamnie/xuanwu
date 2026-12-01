import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../app/providers.dart';
import '../../design/tokens.g.dart';
import '../../design/widgets.dart';
import '../../l10n/l10n.dart';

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
              Text(tr('m.features.thread.demo_pairing_page.1')),
              const SizedBox(height: XwSpace.gap),
              XwButton(
                label: tr('m.features.thread.demo_pairing_page.2'),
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
