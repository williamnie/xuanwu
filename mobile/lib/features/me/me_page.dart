import '../../state/push_state.dart';
import '../../state/theme_mode_state.dart';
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
                label: Text('回到对话', style: xwText(15, weight: FontWeight.w700, color: p.tx)),
              ),
            ),
            const SizedBox(height: 12),
            Text('连接', style: xwText(XwText.cap, weight: FontWeight.w700, color: p.tx3)),
            const SizedBox(height: 8),
            XwCard(
              child: Row(children: [
                Container(width: 8, height: 8, decoration: BoxDecoration(color: connection == null && !demoMode ? p.tx3 : p.good, shape: BoxShape.circle)),
                const SizedBox(width: 12),
                Expanded(
                  child: Text(
                    demoMode ? '演示模式（未连接 hub）' : connection?.baseUrl.host ?? '未连接',
                    style: xwText(15, weight: FontWeight.w700, color: p.tx),
                  ),
                ),
              ]),
            ),
            const SizedBox(height: 18),
            Text('想改什么，回到对话里跟${ref.watch(assistantNameProvider)}说一句就行。模型、消息来源这些在电脑上设置。', style: xwText(XwText.sub, color: p.tx2)),
            const SizedBox(height: XwSpace.gutter),
            Text('主题外观', style: xwText(XwText.cap, weight: FontWeight.w700, color: p.tx3)),
            const SizedBox(height: 8),
            SegmentedButton<ThemeMode>(
              segments: const [
                ButtonSegment(value: ThemeMode.light, label: Text('浅色')),
                ButtonSegment(value: ThemeMode.dark, label: Text('深色')),
                ButtonSegment(value: ThemeMode.system, label: Text('自动'), tooltip: '跟随系统外观'),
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
                    const SnackBar(content: Text('主题设置保存失败，请重试')),
                  );
                }
              },
            ),
            const SizedBox(height: XwSpace.gutter),
            XwCard(child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
              Text('要你定的提醒', style: xwText(XwText.body, weight: FontWeight.w700, color: p.tx)),
              Text(ref.watch(pushControllerProvider), style: xwText(XwText.sub, color: p.tx2)),
              TextButton(onPressed: () => ref.read(pushControllerProvider.notifier).enable(), child: Text('开启通知', style: xwText(XwText.sub, color: p.tx))),
              TextButton(
                onPressed: connection == null || pushTest.isLoading ? null : () => ref.read(pushTestControllerProvider.notifier).send(),
                child: Text(pushTest.isLoading ? '正在发送测试通知…' : '发一条测试通知', style: xwText(XwText.sub, color: connection == null || pushTest.isLoading ? p.tx3 : p.tx)),
              ),
              if (receivedTest)
                Text('这台手机已收到测试通知', key: const ValueKey('push-test-received'), style: xwText(XwText.sub, color: p.good))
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
                  child: Text('断开这台手机', style: xwText(XwText.body, weight: FontWeight.w700, color: p.bad)),
                ),
              ),
          ]),
        ))]),
      ),
    );
  }
}
