import 'dart:async';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:xuanwu_mobile/data/voice_input.dart';
import 'package:xuanwu_mobile/state/voice_state.dart';

class FakeVoice implements VoiceInput {
  void Function(String)? words;
  void Function(String)? error;
  bool available = true;
  int cancelled = 0;
  Completer<bool>? starting;
  @override
  Future<bool> start(void Function(String) onText, void Function(String) onError) async { words=onText; error=onError; return starting == null ? available : await starting!.future; }
  @override
  Future<void> stop() async { words?.call('最后的完整一句'); }
  @override
  Future<void> cancel() async { cancelled++; }
}
void main() {
  test('missing on-device language pack is explained without a cloud fallback', () {
    expect(voiceFailureMessage('on_device_error_13'), contains('端上语音包'));
    expect(voiceFailureMessage('on_device_error_9'), contains('麦克风未授权'));
  });
  late FakeVoice input;
  late ProviderContainer container;
  setUp(() {
    input = FakeVoice();
    container = ProviderContainer(overrides: [voiceInputProvider.overrideWithValue(input)]);
    container.listen(voiceControllerProvider, (_, _) {});
  });
  tearDown(() => container.dispose());
  test('partial text updates live, release awaits final transcription', () async {
    final controller = container.read(voiceControllerProvider.notifier);
    await controller.start(); input.words!('正在说');
    expect(container.read(voiceControllerProvider).text, '正在说');
    expect(await controller.release(), '最后的完整一句');
    expect(container.read(voiceControllerProvider).active, false);
    expect(await controller.release(), isNull);
  });
  test('slide cancel drops transcript and late recognizer callbacks', () async {
    final controller = container.read(voiceControllerProvider.notifier);
    await controller.start(); input.words!('不要发出去'); controller.slide(true);
    expect(await controller.release(), isNull);
    input.words!('迟到结果');
    expect(container.read(voiceControllerProvider).text, '');
    expect(input.cancelled, greaterThan(0));
  });
  test('release during permission initialization cannot start an orphan recording', () async {
    input.starting = Completer<bool>();
    final controller = container.read(voiceControllerProvider.notifier);
    final start = controller.start();
    expect(await controller.release(), isNull);
    input.starting!.complete(true); await start;
    expect(container.read(voiceControllerProvider).active, false);
    expect(input.cancelled, greaterThanOrEqualTo(2));
  });
  test('unavailable engine and recognizer errors degrade to keyboard without a send', () async {
    final controller = container.read(voiceControllerProvider.notifier);
    input.available = false; await controller.start();
    expect(container.read(voiceControllerProvider).error, contains('键盘'));
    input.available = true; await controller.start(); input.error!('麦克风未授权，请用键盘输入');
    expect(await controller.release(), isNull);
    expect(container.read(voiceControllerProvider).error, contains('键盘'));
  });
}
