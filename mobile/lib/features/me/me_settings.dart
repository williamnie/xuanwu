import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../contract/app_contract.dart';
import '../../data/hub_client.dart' show userFacingError;
import '../../design/theme.dart';
import '../../design/tokens.g.dart';
import '../../design/widgets.dart';
import '../../state/settings_state.dart';
import '../../state/assistant_name.dart';
import '../thread/thread_controls.dart';

/// 「我」里的设置（ADR-0099 2.7 修订 2026-11-11、2.11 修订 2026-11-16）：会话跑完怎么提醒、玄武多久主动看一眼、以后都允许的命令程序。
/// 只复用主题选择用的分段胶囊和 XwCard，不新增令牌。
class MeSettingsSection extends ConsumerWidget {
  const MeSettingsSection({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final p = context.xw;
    final state = ref.watch(appSettingsControllerProvider);
    final view = state.value;
    if (view == null) {
      if (state.hasError) return Text('设置读不到：${userFacingError(state.error!)}', key: const ValueKey('settings-error'), style: xwText(XwText.sub, color: p.bad));
      return const SizedBox.shrink();
    }
    final settings = view.settings;
    final controller = ref.read(appSettingsControllerProvider.notifier);
    final busy = view.busy;
    final proactive = settings.proactive;
    void update(Json patch) => controller.updateProactive(patch);
    final name = settings.assistantName;
    return Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
      if (name != null) ...[
        Text('名字', style: xwText(XwText.cap, weight: FontWeight.w700, color: p.tx3)),
        const SizedBox(height: 8),
        XwCard(child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
          Row(children: [
            Expanded(child: Text(name, key: const ValueKey('assistant-name'), style: xwText(XwText.body, weight: FontWeight.w700, color: p.tx))),
            TextButton(
              key: const ValueKey('assistant-rename'),
              onPressed: busy ? null : () async {
                final next = await threadTextInput(context, '给它起个名字', name, maxLength: 12, singleLine: true);
                if (next != null && next != name) await controller.updateAssistantName(next);
              },
              child: Text('改名', style: xwText(XwText.sub, color: busy ? p.tx3 : p.tx)),
            ),
          ]),
          Text('只改称呼，记忆和学会的做法都不变。', style: xwText(XwText.sub, color: p.tx2)),
        ])),
        const SizedBox(height: XwSpace.gutter),
      ],
      if (settings.sessionNotifySupported) ...[
        Text('电脑上的会话跑完', style: xwText(XwText.cap, weight: FontWeight.w700, color: p.tx3)),
        const SizedBox(height: 8),
        XwCard(child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
          Text(switch (settings.sessionNotify) {
            SessionNotify.immediate => '跑完就推送，即使你还在电脑前。',
            SessionNotify.unseen => '跑完 2 分钟里你没在电脑上接着说，才推送。',
            SessionNotify.off => '不推送；回到 App 仍能在信息流里看到。',
          }, key: const ValueKey('session-notify-hint'), style: xwText(XwText.sub, color: p.tx2)),
          _Choice<SessionNotify>(
            key: const ValueKey('session-notify'), label: '提醒我', value: settings.sessionNotify, enabled: !busy,
            options: const [(SessionNotify.immediate, '立即'), (SessionNotify.unseen, '没看到再提醒'), (SessionNotify.off, '不推送')],
            onChanged: controller.updateSessionNotify,
          ),
        ])),
        const SizedBox(height: XwSpace.gutter),
      ],
      Text('${ref.watch(assistantNameProvider)}主动找你', style: xwText(XwText.cap, weight: FontWeight.w700, color: p.tx3)),
      const SizedBox(height: 8),
      XwCard(child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
        Text('早晚报由${ref.watch(assistantNameProvider)}结合最近的事写；要你定的事等太久，${ref.watch(assistantNameProvider)}会提醒一句。不值得打扰的就不说。', style: xwText(XwText.sub, color: p.tx2)),
        const SizedBox(height: 12),
        _Choice<bool>(
          key: const ValueKey('proactive-enabled'), label: '主动看一眼', value: proactive.enabled, enabled: !busy,
          options: const [(true, '开'), (false, '关')], onChanged: (value) => update({'enabled': value}),
        ),
        if (proactive.enabled) ...[
          _Choice<int>(
            key: const ValueKey('proactive-wait'), label: '事情等多久提醒', value: proactive.waitMinutes, enabled: !busy,
            options: const [(30, '半小时'), (60, '1 小时'), (120, '2 小时'), (240, '4 小时')],
            format: (value) => '$value 分钟', onChanged: (value) => update({'wait_minutes': value}),
          ),
          _Choice<int?>(
            key: const ValueKey('proactive-limit'), label: '每天最多提醒', value: proactive.eventDailyLimit, enabled: !busy,
            options: const [(null, '不限'), (0, '不提醒'), (4, '4 次'), (12, '12 次'), (24, '24 次')],
            format: (value) => '$value 次', onChanged: (value) => update({'event_daily_limit': value}),
          ),
          _Choice<int?>(
            key: const ValueKey('proactive-gap'), label: '两次之间至少隔', value: proactive.eventMinGapMinutes, enabled: !busy,
            options: const [(null, '不限'), (15, '15 分'), (30, '30 分'), (60, '1 小时'), (120, '2 小时')],
            format: (value) => '$value 分钟', onChanged: (value) => update({'event_min_gap_minutes': value}),
          ),
          _Choice<String>(
            key: const ValueKey('proactive-midday'), label: '午间看一眼',
            value: proactive.middayEnabled ? proactive.middayAt : '', enabled: !busy,
            options: const [('', '不看'), ('12:00', '12:00'), ('12:30', '12:30'), ('13:30', '13:30')],
            format: (value) => value,
            onChanged: (value) => update(value.isEmpty ? {'midday_enabled': false} : {'midday_enabled': true, 'midday_at': value}),
          ),
        ],
      ])),
      const SizedBox(height: XwSpace.gutter),
      Text('以后都允许的命令', style: xwText(XwText.cap, weight: FontWeight.w700, color: p.tx3)),
      const SizedBox(height: 8),
      XwCard(child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
        if (settings.hostShellAllowed.isEmpty)
          Text('还没有。${ref.watch(assistantNameProvider)}要在电脑上跑命令时，在卡片上点「以后都允许」才会加到这里。', style: xwText(XwText.sub, color: p.tx2))
        else
          for (final item in settings.hostShellAllowed)
            Row(key: ValueKey('allowed-${item.program}'), children: [
              Expanded(child: Text(item.program, style: xwText(XwText.body, weight: FontWeight.w700, color: p.tx, mono: true))),
              TextButton(
                onPressed: busy ? null : () => controller.revokeProgram(item.program),
                child: Text('收回', style: xwText(XwText.sub, color: busy ? p.tx3 : p.bad)),
              ),
            ]),
      ])),
      if (view.error != null)
        Padding(
          padding: const EdgeInsets.only(top: 8),
          child: Text('没改成：${userFacingError(view.error!)}', key: const ValueKey('settings-error'), style: xwText(XwText.sub, color: p.bad)),
        ),
    ]);
  }
}

/// 一行设置：标签 + 分段胶囊。当前值不在选项里（在电脑上改过）时，追加一个显示当前值的分段。
class _Choice<T> extends StatelessWidget {
  const _Choice({
    super.key, required this.label, required this.value, required this.options, required this.onChanged,
    required this.enabled, this.format,
  });

  final String label;
  final T value;
  final List<(T, String)> options;
  final ValueChanged<T> onChanged;
  final bool enabled;
  final String Function(T value)? format;

  @override
  Widget build(BuildContext context) {
    final p = context.xw;
    final all = [...options, if (!options.any((option) => option.$1 == value)) (value, format?.call(value) ?? '$value')];
    return Padding(
      padding: const EdgeInsets.only(top: 12),
      child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
        Text(label, style: xwText(XwText.sub, weight: FontWeight.w600, color: p.tx)),
        const SizedBox(height: 6),
        SegmentedButton<T>(
          segments: [for (final (option, text) in all) ButtonSegment(value: option, label: Text(text, maxLines: 1, softWrap: false))],
          selected: {value},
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
          onSelectionChanged: enabled ? (selection) => onChanged(selection.single) : null,
        ),
      ]),
    );
  }
}
