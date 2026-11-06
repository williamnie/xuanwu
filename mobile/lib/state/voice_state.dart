import 'dart:async';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import '../data/voice_input.dart';

final voiceInputProvider = Provider<VoiceInput>((ref) => OnDeviceVoiceInput());
class VoiceState {
  const VoiceState({this.active = false, this.starting = false, this.cancelled = false, this.text = '', this.error});
  final bool active, starting, cancelled;
  final String text;
  final String? error;
}
class VoiceController extends Notifier<VoiceState> {
  int _generation = 0;
  bool _releasing = false;
  @override
  VoiceState build() {
    final input = ref.watch(voiceInputProvider);
    ref.onDispose(() { _generation++; unawaited(input.cancel()); });
    return const VoiceState();
  }
  Future<void> start() async {
    if (state.active || _releasing) return;
    final input = ref.read(voiceInputProvider);
    final generation = ++_generation;
    state = const VoiceState(active: true, starting: true);
    try {
      final ready = await input.start((text) {
        if (ref.mounted && generation == _generation) state = VoiceState(active: true, text: text, cancelled: state.cancelled);
      }, (message) { if (ref.mounted && generation == _generation) _fail(message); });
      if (!ref.mounted || generation != _generation) { await input.cancel(); return; }
      if (!ready) { _fail(); return; }
      state = VoiceState(active: true, text: state.text, cancelled: state.cancelled);
    } catch (_) { if (ref.mounted && generation == _generation) _fail(); }
  }
  void _fail([String? message]) {
    _generation++;
    unawaited(ref.read(voiceInputProvider).cancel());
    state = VoiceState(error: message ?? '端上语音暂不可用或麦克风未授权，请用键盘输入');
  }
  void slide(bool cancel) {
    if (state.active) state = VoiceState(active: true, starting: state.starting, text: state.text, cancelled: cancel);
  }
  Future<String?> release() async {
    if (!state.active || _releasing) return null;
    if (state.cancelled || state.starting) { await cancel(); return null; }
    _releasing = true;
    final generation = _generation;
    try {
      await ref.read(voiceInputProvider).stop();
      if (!ref.mounted || generation != _generation) return null;
      final text = state.text.trim();
      state = VoiceState(error: text.isEmpty ? '没有听清，请再试一次或用键盘输入' : null);
      _generation++;
      return text.isEmpty ? null : text;
    } catch (_) { if (ref.mounted) _fail(); return null; }
    finally { _releasing = false; }
  }
  Future<void> cancel() async {
    _generation++;
    state = const VoiceState();
    await ref.read(voiceInputProvider).cancel();
  }
}
final voiceControllerProvider = NotifierProvider.autoDispose<VoiceController, VoiceState>(VoiceController.new);
