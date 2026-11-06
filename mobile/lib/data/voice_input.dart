import 'dart:async';
import 'dart:io';
import 'package:speech_to_text/speech_to_text.dart';

abstract interface class VoiceInput {
  Future<bool> start(void Function(String) onText, void Function(String) onError);
  Future<void> stop();
  Future<void> cancel();
}

/// Android uses our strict createOnDeviceSpeechRecognizer channel adapter.
/// There is deliberately no network recognition fallback (including older Android/iOS).
class OnDeviceVoiceInput implements VoiceInput {
  final SpeechToText _speech = SpeechToText();
  Completer<void>? _final;
  void Function(String)? _error;
  @override
  Future<bool> start(void Function(String) onText, void Function(String) onError) async {
    if (!Platform.isAndroid) return false;
    _error = onError;
    final ready = await _speech.initialize(onError: (error) { _error?.call(voiceFailureMessage(error.errorMsg)); _complete(); }, finalTimeout: const Duration(seconds: 2));
    if (!ready) return false;
    _final = Completer<void>();
    await _speech.listen(onResult: (result) { onText(result.recognizedWords); if (result.finalResult) _complete(); },
      listenOptions: SpeechListenOptions(onDevice: true, partialResults: true, cancelOnError: true,
        listenMode: ListenMode.dictation, listenFor: const Duration(seconds: 60)));
    return true;
  }
  void _complete() { if (_final?.isCompleted == false) _final!.complete(); }
  @override
  Future<void> stop() async {
    await _speech.stop();
    await _final?.future.timeout(const Duration(seconds: 3), onTimeout: () {});
  }
  @override
  Future<void> cancel() async { _error = null; _complete(); await _speech.cancel(); }
}

String voiceFailureMessage(String code) {
  if (code == 'on_device_error_12' || code == 'on_device_error_13') {
    return '这台手机缺少当前语言的端上语音包，请用键盘输入';
  }
  if (code == 'on_device_error_9') return '麦克风未授权，请用键盘输入';
  if (code == 'on_device_error_6' || code == 'on_device_error_7') return '没有听清，请再试一次或用键盘输入';
  return '端上语音暂不可用，请用键盘输入';
}
