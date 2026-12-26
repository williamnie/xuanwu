import '../../state/push_state.dart';
import '../../state/theme_mode_state.dart';
import '../../state/voice_state.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../app/providers.dart';
import '../../design/theme.dart';
import '../../design/tokens.g.dart';
import '../../design/widgets.dart';
import '../../data/hub_client.dart' show userFacingError;
import 'me_settings.dart';
import '../../state/assistant_name.dart';
import '../../l10n/l10n.dart';

/// 我：连着哪台、玄武主动找你的频率、以后都允许的命令（可收回）、断开（ADR 2.7 及 2026-11-11 修订，设计稿 13）。
class MePage extends ConsumerWidget {
  const MePage({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final p = context.xw;
    final connection = ref.watch(hubConnectionProvider);
    final pushTest = ref.watch(pushTestControllerProvider);
    final receivedTest = ref.watch(pushTestReceiptProvider);
    return Scaffold(
      body: SafeArea(
        child: CustomScrollView(slivers: [SliverFillRemaining(hasScrollBody: false, child: Padding(
          padding: const EdgeInsets.fromLTRB(16, 8, 16, 24),
          child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
            Align(
              alignment: Alignment.centerLeft,
              child: TextButton.icon(
                onPressed: () => context.canPop() ? context.pop() : context.go('/'),
                icon: Icon(Icons.chevron_left_rounded, color: p.tx),
                label: Text(tr('m.features.me.me_page.1'), style: xwText(15, weight: FontWeight.w700, color: p.tx)),
              ),
            ),
            const SizedBox(height: 12),
            Text(tr('m.features.me.me_page.2'), style: xwText(XwText.cap, weight: FontWeight.w700, color: p.tx3)),
            const SizedBox(height: 8),
            XwCard(
              child: Row(children: [
                Container(width: 8, height: 8, decoration: BoxDecoration(color: connection == null && !demoMode ? p.tx3 : p.good, shape: BoxShape.circle)),
                const SizedBox(width: 12),
                Expanded(
                  child: Text(
                    demoMode ? tr('m.features.me.me_page.3') : connection?.baseUrl.host ?? tr('m.features.me.me_page.4'),
                    style: xwText(15, weight: FontWeight.w700, color: p.tx),
                  ),
                ),
              ]),
            ),
            const SizedBox(height: 18),
            Text(tr('m.features.me.me_page.5', {'v': ref.watch(assistantNameProvider)}), style: xwText(XwText.sub, color: p.tx2)),
            const SizedBox(height: XwSpace.gutter),
            Text(tr('m.features.me.me_page.6'), style: xwText(XwText.cap, weight: FontWeight.w700, color: p.tx3)),
            const SizedBox(height: 8),
            SegmentedButton<ThemeMode>(
              segments: [
                ButtonSegment(value: ThemeMode.light, label: Text(tr('m.features.me.me_page.7'))),
                ButtonSegment(value: ThemeMode.dark, label: Text(tr('m.features.me.me_page.8'))),
                ButtonSegment(value: ThemeMode.system, label: Text(tr('m.features.me.me_page.9')), tooltip: tr('m.features.me.me_page.10')),
              ],
              selected: {ref.watch(themeModeProvider)},
              showSelectedIcon: false,
              style: SegmentedButton.styleFrom(
                backgroundColor: p.s1,
                foregroundColor: p.tx2,
                selectedBackgroundColor: p.tx,
                selectedForegroundColor: p.bg,
                minimumSize: const Size(0, XwSize.touch),
                side: BorderSide(color: p.s3),
                shape: const StadiumBorder(),
                textStyle: xwText(XwText.sub, weight: FontWeight.w600),
              ),
              onSelectionChanged: (selection) async {
                try {
                  await ref.read(themeModeProvider.notifier).select(selection.single);
                } catch (_) {
                  if (!context.mounted) return;
                  ScaffoldMessenger.of(context).showSnackBar(
                    SnackBar(content: Text(tr('m.features.me.me_page.11'))),
                  );
                }
              },
            ),
            const SizedBox(height: XwSpace.gutter),
            if (ref.watch(voiceControllerProvider.select((voice) => voice.supported))) ...[
              _VoiceSettingsCard(),
              const SizedBox(height: XwSpace.gutter),
            ],
            XwCard(child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
              Text(tr('m.features.me.me_page.12'), style: xwText(XwText.body, weight: FontWeight.w700, color: p.tx)),
              Text(ref.watch(pushControllerProvider), style: xwText(XwText.sub, color: p.tx2)),
              TextButton(onPressed: () => ref.read(pushControllerProvider.notifier).enable(), child: Text(tr('m.features.me.me_page.13'), style: xwText(XwText.sub, color: p.tx))),
              TextButton(
                onPressed: connection == null || pushTest.isLoading ? null : () => ref.read(pushTestControllerProvider.notifier).send(),
                child: Text(pushTest.isLoading ? tr('m.features.me.me_page.14') : tr('m.features.me.me_page.15'), style: xwText(XwText.sub, color: connection == null || pushTest.isLoading ? p.tx3 : p.tx)),
              ),
              if (receivedTest)
                Text(tr('m.features.me.me_page.16'), key: const ValueKey('push-test-received'), style: xwText(XwText.sub, color: p.good))
              else if (pushTest.hasValue && pushTest.value != null)
                Text(pushTest.value!.label, key: const ValueKey('push-test-result'), style: xwText(XwText.sub, color: p.tx2)),
              if (pushTest.hasError)
                Text(userFacingError(pushTest.error!), key: const ValueKey('push-test-error'), style: xwText(XwText.sub, color: p.bad)),
            ])),
            if (!demoMode) ...[
              const SizedBox(height: XwSpace.gutter),
              const MeSettingsSection(),
            ],
            const SizedBox(height: XwSpace.gutter),
            const Spacer(),
            if (!demoMode)
              SizedBox(
                height: XwSize.control,
                child: TextButton(
                  style: TextButton.styleFrom(backgroundColor: p.s1, foregroundColor: p.bad, shape: const StadiumBorder()),
                  onPressed: () async {
                    await ref.read(hubConnectionProvider.notifier).disconnect();
                    if (context.mounted) context.go('/pair');
                  },
                  child: Text(tr('m.features.me.me_page.17'), style: xwText(XwText.body, weight: FontWeight.w700, color: p.bad)),
                ),
              ),
          ]),
        ))]),
      ),
    );
  }
}

class _VoiceSettingsCard extends ConsumerWidget {
  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final p = context.xw;
    final voice = ref.watch(voiceControllerProvider);
    final statusText = demoMode
        ? tr('m.v04.me.voice_demo')
        : tr('m.v04.me.voice_status', {
            'asr': voice.status.asrEnabled ? tr('m.v04.me.ready') : tr('m.v04.me.unconfigured'),
            'tts': voice.status.ttsEnabled ? tr('m.v04.me.ready') : tr('m.v04.me.unconfigured'),
          });
    return XwCard(
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(tr('m.v04.me.voice_title'), style: xwText(XwText.body, weight: FontWeight.w700, color: p.tx)),
          const SizedBox(height: 2),
          Text(statusText, style: xwText(XwText.cap, color: p.tx2)),
          const SizedBox(height: 10),
          Row(
            children: [
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(tr('m.v04.me.auto_speak_label'), style: xwText(XwText.sub, weight: FontWeight.w600, color: p.tx)),
                    const SizedBox(height: 2),
                    Text(tr('m.v04.me.voice_sub'), style: xwText(XwText.cap, color: p.tx3)),
                  ],
                ),
              ),
              const SizedBox(width: 12),
              Switch(
                key: const ValueKey('voice-auto-speak-switch'),
                value: voice.autoSpeakOnVoice,
                activeThumbColor: p.accent,
                onChanged: (v) => ref.read(voiceControllerProvider.notifier).setAutoSpeakOnVoice(v),
              ),
            ],
          ),
        ],
      ),
    );
  }
}
