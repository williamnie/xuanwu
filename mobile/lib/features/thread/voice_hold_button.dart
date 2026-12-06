import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../design/theme.dart';
import '../../design/tokens.g.dart';
import '../../l10n/l10n.dart';
import '../../state/voice_state.dart';

/// 微信式按住说话按钮（A 方案）：按住录音，上滑超过 56px 取消，松手直接转文字并发送。
class VoiceHoldButton extends ConsumerStatefulWidget {
  const VoiceHoldButton({
    super.key,
    required this.enabled,
    required this.onTranscribed,
  });

  final bool enabled;
  final Future<void> Function(String text) onTranscribed;

  @override
  ConsumerState<VoiceHoldButton> createState() => _VoiceHoldButtonState();
}

class _VoiceHoldButtonState extends ConsumerState<VoiceHoldButton> {
  static const double _cancelOffsetY = -56;

  @override
  Widget build(BuildContext context) {
    final p = context.xw;
    final voice = ref.watch(voiceControllerProvider);
    final controller = ref.read(voiceControllerProvider.notifier);
    final recording = voice.phase == VoiceRecordPhase.recording;
    final cancelling = voice.phase == VoiceRecordPhase.cancelling;
    final transcribing = voice.phase == VoiceRecordPhase.transcribing;

    final bg = cancelling
        ? p.bad
        : recording
        ? p.accent
        : p.s2;
    final fg = cancelling
        ? p.bg
        : recording
        ? p.onAccent
        : (widget.enabled ? p.tx : p.tx3);

    return Tooltip(
      message: tr('m.v04.voice.hold_tip'),
      child: Semantics(
        button: true,
        label: tr('m.v04.voice.hold_label'),
        child: GestureDetector(
          onLongPressStart: !widget.enabled || transcribing
              ? null
              : (_) async {
                  HapticFeedback.mediumImpact();
                  await controller.startRecording();
                },
          onLongPressMoveUpdate: !widget.enabled || transcribing
              ? null
              : (details) {
                  controller.setCancelling(details.localOffsetFromOrigin.dy <= _cancelOffsetY);
                },
          onLongPressEnd: !widget.enabled || transcribing
              ? null
              : (_) async {
                  final text = await controller.finishRecording();
                  if (text != null && text.isNotEmpty) {
                    await widget.onTranscribed(text);
                  }
                },
          onLongPressCancel: () async {
            controller.setCancelling(true);
            await controller.finishRecording();
          },
          child: SizedBox.square(
            dimension: XwSize.control,
            child: DecoratedBox(
              decoration: BoxDecoration(color: bg, shape: BoxShape.circle),
              child: Center(
                child: transcribing
                    ? SizedBox.square(
                        dimension: XwText.body,
                        child: CircularProgressIndicator(strokeWidth: 2, color: p.tx3),
                      )
                    : Icon(
                        cancelling ? Icons.close_rounded : Icons.mic_none_rounded,
                        size: 22,
                        color: fg,
                      ),
              ),
            ),
          ),
        ),
      ),
    );
  }
}

/// 录音/转文字时悬浮在输入框上方的状态提示条。
class VoiceStatusBanner extends ConsumerWidget {
  const VoiceStatusBanner({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final p = context.xw;
    final voice = ref.watch(voiceControllerProvider);
    if (voice.phase == VoiceRecordPhase.idle) return const SizedBox.shrink();

    final cancelling = voice.phase == VoiceRecordPhase.cancelling;
    final transcribing = voice.phase == VoiceRecordPhase.transcribing;
    final bg = cancelling ? p.badSoft : p.accentSoft;
    final fg = cancelling ? p.bad : p.accentInk;
    final label = cancelling
        ? tr('m.v04.voice.release_cancel')
        : transcribing
        ? tr('m.v04.voice.transcribing')
        : tr('m.v04.voice.listening');

    return Container(
      margin: const EdgeInsets.only(bottom: 8),
      padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 8),
      decoration: BoxDecoration(
        color: bg,
        borderRadius: BorderRadius.circular(XwRadius.pill),
      ),
      child: Row(
        mainAxisSize: MainAxisSize.min,
        children: [
          Icon(
            cancelling
                ? Icons.delete_outline_rounded
                : transcribing
                ? Icons.graphic_eq_rounded
                : Icons.mic_rounded,
            size: 16,
            color: fg,
          ),
          const SizedBox(width: 8),
          Text(label, style: xwText(XwText.cap, color: fg, weight: FontWeight.w700)),
        ],
      ),
    );
  }
}
