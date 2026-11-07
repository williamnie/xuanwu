import 'dart:async';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import '../../app/providers.dart';
import '../../design/theme.dart';
import '../../design/tokens.g.dart';
import '../../design/widgets.dart';
import '../../state/voice_state.dart';

class VoiceComposer extends ConsumerStatefulWidget {
  const VoiceComposer({super.key, required this.hint, required this.onSubmit, this.focusNode, this.revising = false});
  final String hint;
  final FutureOr<void> Function(String) onSubmit;
  final FocusNode? focusNode;
  final bool revising;
  @override
  ConsumerState<VoiceComposer> createState() => _VoiceComposerState();
}
class _VoiceComposerState extends ConsumerState<VoiceComposer> {
  final _text = TextEditingController();
  final _fallbackFocus = FocusNode();
  OverlayEntry? _overlay;
  VoiceController? _voice;
  bool _sending = false;
  @override
  void dispose() {
    _overlay?.remove(); _overlay?.dispose();
    _text.dispose(); _fallbackFocus.dispose(); super.dispose();
  }
  void _show(VoiceState state) {
    if (!state.active) { _overlay?.remove(); _overlay?.dispose(); _overlay = null; return; }
    if (_overlay == null) {
      _overlay = OverlayEntry(builder: (context) => IgnorePointer(child: VoiceOverlay(state: ref.read(voiceControllerProvider))));
      Overlay.of(context).insert(_overlay!);
    }
    _overlay!.markNeedsBuild();
  }
  Future<void> _release() async {
    final text = await ref.read(voiceControllerProvider.notifier).release();
    if (!mounted || text == null || _sending) return;
    _sending = true;
    _text.text = text;
    try { await widget.onSubmit(text); if (mounted) _text.clear(); }
    catch (_) { /* Preserve transcription as an editable draft if the hub is offline. */ }
    finally { _sending = false; }
  }
  @override
  Widget build(BuildContext context) {
    final state = ref.watch(voiceControllerProvider);
    _voice = ref.read(voiceControllerProvider.notifier);
    ref.listen(voiceControllerProvider, (_, next) {
      _show(next);
      if (next.error != null) (widget.focusNode ?? _fallbackFocus).requestFocus();
    });
    ref.listen(appForegroundProvider, (_, online) { if (!online) unawaited(_voice?.cancel()); });
    return Column(mainAxisSize: MainAxisSize.min, children: [
      if (state.error != null) Padding(padding: const EdgeInsets.all(XwSpace.gap),
        child: Text(state.error!, style: xwText(XwText.sub, color: context.xw.tx2))),
      XwComposer(hint: widget.hint, onSubmit: widget.onSubmit, textController: _text,
        focusNode: widget.focusNode ?? _fallbackFocus, revising: widget.revising,
        onVoice: () { if (!_sending) { FocusScope.of(context).unfocus(); unawaited(_voice!.start()); } },
        onVoiceMove: (dy) => _voice!.slide(dy < -XwSize.control),
        onVoiceEnd: () => unawaited(_release()), onVoiceCancel: () => unawaited(_voice?.cancel())),
    ]);
  }
}

/// Design 08; ignores pointer events so the original hold gesture owns release/cancel.
class VoiceOverlay extends StatelessWidget {
  const VoiceOverlay({super.key, required this.state});
  final VoiceState state;
  @override
  Widget build(BuildContext context) {
    final p = context.xw;
    return Material(color: p.scrim, child: SafeArea(child: Padding(
      padding: const EdgeInsets.all(XwSpace.cardPad),
      child: Column(mainAxisAlignment: MainAxisAlignment.end, crossAxisAlignment: CrossAxisAlignment.stretch, children: [
        Flexible(child: SingleChildScrollView(child: Text(state.text.isEmpty ? (state.starting ? '正在准备端上语音…' : '你说，我听着') : state.text,
          style: xwText(XwText.voice, weight: FontWeight.w700, color: p.tx)))),
        const SizedBox(height: XwSize.touch),
        Center(child: Icon(Icons.graphic_eq_rounded, size: XwSize.control, color: p.tx2)),
        const SizedBox(height: XwSpace.cardPad),
        Center(child: Container(width: XwSize.voice, height: XwSize.voice,
          decoration: BoxDecoration(shape: BoxShape.circle, color: state.cancelled ? p.s2 : p.accent),
          child: Icon(state.cancelled ? Icons.close_rounded : Icons.mic_none_rounded, size: XwSize.touch, color: state.cancelled ? p.tx : p.onAccent))),
        const SizedBox(height: XwSpace.cardPad),
        Text(state.cancelled ? '松开取消' : '松开发送 · 上滑取消', textAlign: TextAlign.center,
          style: xwText(XwText.body, weight: FontWeight.w700, color: p.tx)),
        const SizedBox(height: XwSpace.gap),
        Text('在手机上转写，录音不离开这台手机', textAlign: TextAlign.center, style: xwText(XwText.cap, color: p.tx2)),
        const SizedBox(height: XwSpace.cardPad),
      ]),
    )));
  }
}
