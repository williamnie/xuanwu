import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../design/theme.dart';
import '../../design/tokens.g.dart';
import '../../l10n/l10n.dart';
import '../../state/voice_state.dart';

/// 微信式输入框左侧切换键：键盘输入 ↔ 语音输入。
class VoiceModeToggleButton extends StatelessWidget {
  const VoiceModeToggleButton({
    super.key,
    required this.voiceMode,
    required this.enabled,
    required this.onPressed,
  });

  final bool voiceMode;
  final bool enabled;
  final VoidCallback onPressed;

  @override
  Widget build(BuildContext context) {
    final p = context.xw;
    return SizedBox.square(
      dimension: XwSize.control,
      child: IconButton(
        key: const ValueKey('voice-mode-toggle'),
        onPressed: enabled ? onPressed : null,
        tooltip: voiceMode ? tr('m.v04.voice.switch_to_keyboard') : tr('m.v04.voice.switch_to_voice'),
        style: IconButton.styleFrom(
          backgroundColor: p.s2,
          foregroundColor: p.tx,
          disabledBackgroundColor: p.s2,
          disabledForegroundColor: p.tx3,
          shape: const CircleBorder(),
        ),
        icon: Icon(
          voiceMode ? Icons.keyboard_alt_outlined : Icons.graphic_eq_rounded,
          size: 20,
        ),
      ),
    );
  }
}

/// 微信式全宽「按住 转文字」语音大条：按下即录（无长按延迟），上滑超过 56px 取消，松手转文字并发送。
class VoiceHoldBar extends ConsumerStatefulWidget {
  const VoiceHoldBar({
    super.key,
    required this.enabled,
    required this.onTranscribed,
  });

  final bool enabled;
  final Future<void> Function(String text) onTranscribed;

  @override
  ConsumerState<VoiceHoldBar> createState() => _VoiceHoldBarState();
}

class _VoiceHoldBarState extends ConsumerState<VoiceHoldBar> {
  static const double _cancelOffsetY = -56;
  int? _activePointer;
  double _startY = 0;
  bool _holding = false;

  Future<void> _onPointerDown(PointerDownEvent event) async {
    final voice = ref.read(voiceControllerProvider);
    if (!widget.enabled || voice.phase == VoiceRecordPhase.transcribing || _holding) return;
    _activePointer = event.pointer;
    _startY = event.position.dy;
    _holding = true;
    HapticFeedback.mediumImpact();
    await ref.read(voiceControllerProvider.notifier).startRecording();
  }

  void _onPointerMove(PointerMoveEvent event) {
    if (!_holding || event.pointer != _activePointer) return;
    final dy = event.position.dy - _startY;
    ref.read(voiceControllerProvider.notifier).setCancelling(dy <= _cancelOffsetY);
  }

  Future<void> _onPointerUp(PointerUpEvent event) async {
    if (!_holding || event.pointer != _activePointer) return;
    _holding = false;
    _activePointer = null;
    final text = await ref.read(voiceControllerProvider.notifier).finishRecording();
    if (text != null && text.isNotEmpty) {
      await widget.onTranscribed(text);
    }
  }

  Future<void> _onPointerCancel(PointerCancelEvent event) async {
    if (!_holding || event.pointer != _activePointer) return;
    _holding = false;
    _activePointer = null;
    final controller = ref.read(voiceControllerProvider.notifier);
    controller.setCancelling(true);
    await controller.finishRecording();
  }

  @override
  Widget build(BuildContext context) {
    final p = context.xw;
    final voice = ref.watch(voiceControllerProvider);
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
        : (widget.enabled ? p.tx2 : p.tx3);
    final label = cancelling
        ? tr('m.v04.voice.release_cancel_short')
        : recording
        ? tr('m.v04.voice.release_send')
        : transcribing
        ? tr('m.v04.voice.transcribing')
        : tr('m.v04.voice.hold_to_transcribe');

    return Tooltip(
      message: tr('m.v04.voice.hold_tip'),
      child: Semantics(
        button: true,
        label: label,
        child: Listener(
          behavior: HitTestBehavior.opaque,
          onPointerDown: _onPointerDown,
          onPointerMove: _onPointerMove,
          onPointerUp: _onPointerUp,
          onPointerCancel: _onPointerCancel,
          child: Container(
            key: const ValueKey('voice-hold-bar'),
            height: XwSize.control,
            alignment: Alignment.center,
            padding: const EdgeInsets.symmetric(horizontal: 14),
            decoration: BoxDecoration(
              color: bg,
              borderRadius: BorderRadius.circular(XwRadius.pill),
            ),
            child: Row(
              mainAxisSize: MainAxisSize.min,
              children: [
                if (transcribing) ...[
                  SizedBox.square(
                    dimension: XwText.cap,
                    child: CircularProgressIndicator(strokeWidth: 2, color: p.tx3),
                  ),
                  const SizedBox(width: 8),
                ],
                Text(
                  label,
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: xwText(XwText.body, color: fg, weight: FontWeight.w600),
                ),
              ],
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
