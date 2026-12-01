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
import '../../l10n/l10n.dart';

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
      if (state.hasError) return Text(tr('m.features.me.me_settings.1', {'v': userFacingError(state.error!)}), key: const ValueKey('settings-error'), style: xwText(XwText.sub, color: p.bad));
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
        Text(tr('m.features.me.me_settings.2'), style: xwText(XwText.cap, weight: FontWeight.w700, color: p.tx3)),
        const SizedBox(height: 8),
        XwCard(child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
          Row(children: [
            Expanded(child: Text(name, key: const ValueKey('assistant-name'), style: xwText(XwText.body, weight: FontWeight.w700, color: p.tx))),
            TextButton(
              key: const ValueKey('assistant-rename'),
              onPressed: busy ? null : () async {
                final next = await threadTextInput(context, tr('m.features.me.me_settings.3'), name, maxLength: 12, singleLine: true);
                if (next != null && next != name) await controller.updateAssistantName(next);
              },
              child: Text(tr('m.features.me.me_settings.4'), style: xwText(XwText.sub, color: busy ? p.tx3 : p.tx)),
            ),
          ]),
          Text(tr('m.features.me.me_settings.5'), style: xwText(XwText.sub, color: p.tx2)),
        ])),
        const SizedBox(height: XwSpace.gutter),
      ],
      if (settings.sessionNotifySupported) ...[
        Text(tr('m.features.me.me_settings.6'), style: xwText(XwText.cap, weight: FontWeight.w700, color: p.tx3)),
        const SizedBox(height: 8),
        XwCard(child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
          Text(switch (settings.sessionNotify) {
            SessionNotify.immediate => tr('m.features.me.me_settings.7'),
            SessionNotify.unseen => tr('m.features.me.me_settings.8'),
            SessionNotify.off => tr('m.features.me.me_settings.9'),
          }, key: const ValueKey('session-notify-hint'), style: xwText(XwText.sub, color: p.tx2)),
          _Choice<SessionNotify>(
            key: const ValueKey('session-notify'), label: tr('m.features.me.me_settings.10'), value: settings.sessionNotify, enabled: !busy,
            options: [(SessionNotify.immediate, tr('m.features.me.me_settings.11')), (SessionNotify.unseen, tr('m.features.me.me_settings.12')), (SessionNotify.off, tr('m.features.me.me_settings.13'))],
            onChanged: controller.updateSessionNotify,
          ),
        ])),
        const SizedBox(height: XwSpace.gutter),
      ],
      Text(tr('m.features.me.me_settings.14', {'v': ref.watch(assistantNameProvider)}), style: xwText(XwText.cap, weight: FontWeight.w700, color: p.tx3)),
      const SizedBox(height: 8),
      XwCard(child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
        Text(tr('m.features.me.me_settings.15', {'v': ref.watch(assistantNameProvider)}), style: xwText(XwText.sub, color: p.tx2)),
        const SizedBox(height: 12),
        _Choice<bool>(
          key: const ValueKey('proactive-enabled'), label: tr('m.features.me.me_settings.16'), value: proactive.enabled, enabled: !busy,
          options: [(true, tr('m.features.me.me_settings.17')), (false, tr('m.features.me.me_settings.18'))], onChanged: (value) => update({'enabled': value}),
        ),
        if (proactive.enabled) ...[
          _Choice<int>(
            key: const ValueKey('proactive-wait'), label: tr('m.features.me.me_settings.19'), value: proactive.waitMinutes, enabled: !busy,
            options: [(30, tr('m.features.me.me_settings.20')), (60, tr('m.features.me.me_settings.21')), (120, tr('m.features.me.me_settings.22')), (240, tr('m.features.me.me_settings.23'))],
            format: (value) => tr('m.features.me.me_settings.24', {'value': value}), onChanged: (value) => update({'wait_minutes': value}),
          ),
          _Choice<int?>(
            key: const ValueKey('proactive-limit'), label: tr('m.features.me.me_settings.25'), value: proactive.eventDailyLimit, enabled: !busy,
            options: [(null, tr('m.features.me.me_settings.26')), (0, tr('m.features.me.me_settings.27')), (4, tr('m.features.me.me_settings.28')), (12, tr('m.features.me.me_settings.29')), (24, tr('m.features.me.me_settings.30'))],
            format: (value) => tr('m.features.me.me_settings.31', {'value': value}), onChanged: (value) => update({'event_daily_limit': value}),
          ),
          _Choice<int?>(
            key: const ValueKey('proactive-gap'), label: tr('m.features.me.me_settings.32'), value: proactive.eventMinGapMinutes, enabled: !busy,
            options: [(null, tr('m.features.me.me_settings.26')), (15, tr('m.features.me.me_settings.33')), (30, tr('m.features.me.me_settings.34')), (60, tr('m.features.me.me_settings.21')), (120, tr('m.features.me.me_settings.22'))],
            format: (value) => tr('m.features.me.me_settings.24', {'value': value}), onChanged: (value) => update({'event_min_gap_minutes': value}),
          ),
          _Choice<String>(
            key: const ValueKey('proactive-midday'), label: tr('m.features.me.me_settings.35'),
            value: proactive.middayEnabled ? proactive.middayAt : '', enabled: !busy,
            options: [('', tr('m.features.me.me_settings.36')), ('12:00', '12:00'), ('12:30', '12:30'), ('13:30', '13:30')],
            format: (value) => value,
            onChanged: (value) => update(value.isEmpty ? {'midday_enabled': false} : {'midday_enabled': true, 'midday_at': value}),
          ),
        ],
      ])),
      const SizedBox(height: XwSpace.gutter),
      Text(tr('m.features.me.me_settings.37'), style: xwText(XwText.cap, weight: FontWeight.w700, color: p.tx3)),
      const SizedBox(height: 8),
      XwCard(child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
        if (settings.hostShellAllowed.isEmpty)
          Text(tr('m.features.me.me_settings.38', {'v': ref.watch(assistantNameProvider)}), style: xwText(XwText.sub, color: p.tx2))
        else
          for (final item in settings.hostShellAllowed)
            Row(key: ValueKey('allowed-${item.program}'), children: [
              Expanded(child: Text(item.program, style: xwText(XwText.body, weight: FontWeight.w700, color: p.tx, mono: true))),
              TextButton(
                onPressed: busy ? null : () => controller.revokeProgram(item.program),
                child: Text(tr('m.features.me.me_settings.39'), style: xwText(XwText.sub, color: busy ? p.tx3 : p.bad)),
              ),
            ]),
      ])),
      if (view.error != null)
        Padding(
          padding: const EdgeInsets.only(top: 8),
          child: Text(tr('m.features.me.me_settings.40', {'v': userFacingError(view.error!)}), key: const ValueKey('settings-error'), style: xwText(XwText.sub, color: p.bad)),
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
