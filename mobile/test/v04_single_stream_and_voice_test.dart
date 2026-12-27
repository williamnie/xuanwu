import 'dart:async';
import 'dart:typed_data';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:xuanwu_mobile/app/providers.dart';
import 'package:xuanwu_mobile/data/feed_repository.dart';
import 'package:xuanwu_mobile/data/thread_demo_repository.dart';
import 'package:xuanwu_mobile/design/theme.dart';
import 'package:xuanwu_mobile/features/thread/thread_screen.dart';
import 'package:xuanwu_mobile/features/thread/voice_hold_button.dart';
import 'package:xuanwu_mobile/state/voice_state.dart';

import 'fixtures/countdown_feed.dart';
import 'fixtures/thread_screen_harness.dart';

class _FakeVoiceApi implements VoiceApi {
  bool asrEnabled = true;
  bool ttsEnabled = true;
  int transcribeCalls = 0;
  int speakCalls = 0;
  String? spoken;
  bool autoSpeak = true;
  final List<bool> setAutoSpeakCalls = [];
  String nextText = '把客厅鱼缸灯调暗一点';

  @override
  Future<VoiceStatus> status() async => VoiceStatus(asrEnabled: asrEnabled, ttsEnabled: ttsEnabled, autoSpeak: autoSpeak);

  @override
  Future<bool> setAutoSpeak(bool value) async {
    autoSpeak = value;
    setAutoSpeakCalls.add(value);
    return value;
  }

  @override
  Future<String> transcribe(String filePath, {String? language}) async {
    transcribeCalls++;
    return nextText;
  }

  @override
  Future<Uint8List> speak(String text) async {
    speakCalls++;
    spoken = text;
    return Uint8List.fromList([0x49, 0x44, 0x33, 0x03]);
  }
}

class _FakeRecorder implements VoiceRecorderAdapter {
  bool started = false;
  bool cancelled = false;
  String? lastPath;

  @override
  Future<bool> hasPermission() async => true;

  @override
  Future<void> start(String path) async {
    started = true;
    lastPath = path;
  }

  @override
  Future<String?> stop() async => lastPath ?? '/tmp/fake_voice.m4a';

  @override
  Future<void> cancel() async {
    cancelled = true;
  }

  @override
  Future<void> dispose() async {}
}

class _FakePlayer implements VoicePlayerAdapter {
  final _done = StreamController<void>.broadcast();
  int playCount = 0;
  int stopCount = 0;

  @override
  Stream<void> get onComplete => _done.stream;

  @override
  Future<void> playBytes(Uint8List bytes) async {
    playCount++;
  }

  @override
  Future<void> stop() async {
    stopCount++;
  }

  @override
  Future<void> dispose() => _done.close();
}

class _ReplyFeed extends CountdownFeed implements LiveReplyRepository {
  _ReplyFeed() : super(empty: true);
  final replies = StreamController<LiveReply>.broadcast();

  @override
  Stream<LiveReply> get liveReplies => replies.stream;
}

void main() {
  for (final (tts, auto) in [(false, true), (true, true), (true, false)]) {
    testWidgets('语音提问只在回复完成后按能力和偏好朗读，朗读 $tts，自动 $auto', (tester) async {
      final repo = _ReplyFeed();
      final api = _FakeVoiceApi()
        ..ttsEnabled = tts
        ..autoSpeak = auto;
      final player = _FakePlayer();
      addTearDown(repo.replies.close);
      addTearDown(player.dispose);
      await pumpThread(tester, repo, overrides: [
        voiceApiProvider.overrideWithValue(api),
        voicePlayerProvider.overrideWithValue(player),
      ]);
      final container = ProviderScope.containerOf(tester.element(find.byType(ThreadScreen)));
      final errors = <String>[];
      final sub = container.listen(voiceControllerProvider, (_, voice) {
        if (voice.error != null) errors.add(voice.error!);
      });
      addTearDown(sub.close);
      await tester.tap(find.byKey(const ValueKey('voice-mode-toggle')));
      await tester.pumpAndSettle();
      await tester.widget<VoiceHoldBar>(find.byType(VoiceHoldBar)).onTranscribed(api.nextText);
      repo.replies.add(const LiveReply('c2:1', '鱼缸灯'));
      await tester.pump();
      repo.replies.add(const LiveReply('c2:1', '鱼缸灯已关闭'));
      await tester.pump();
      expect(api.speakCalls, 0);
      repo.replies.add(const LiveReply('c2:1', '鱼缸灯已关闭', done: true));
      await tester.pumpAndSettle();
      expect(errors, isEmpty);
      expect(find.byType(SnackBar), findsNothing);
      expect(api.spoken, tts && auto ? '鱼缸灯已关闭' : null);
      expect(api.speakCalls, tts && auto ? 1 : 0);
      expect(player.playCount, api.speakCalls);
      expect(container.read(voiceControllerProvider).autoSpeakOnVoice, auto);
      expect(api.setAutoSpeakCalls, isEmpty);

      // 之后才接上朗读，不能补读之前那条回复。
      api.ttsEnabled = true;
      await container.read(voiceControllerProvider.notifier).refreshStatus();
      await tester.pumpAndSettle();
      expect(api.speakCalls, tts && auto ? 1 : 0);
    });
  }

  for (final (asr, tts) in [(false, false), (true, false), (false, true), (true, true)]) {
    testWidgets('语音入口按配置显示，识别 $asr，朗读 $tts', (tester) async {
      final api = _FakeVoiceApi()
        ..asrEnabled = asr
        ..ttsEnabled = tts
        ..autoSpeak = false;
      final player = _FakePlayer();
      addTearDown(player.dispose);
      await pumpThread(tester, CountdownFeed(empty: true), overrides: [
        voiceApiProvider.overrideWithValue(api),
        voicePlayerProvider.overrideWithValue(player),
      ]);

      final toggle = find.byKey(const ValueKey('voice-mode-toggle'));
      final speak = find.byIcon(Icons.volume_up_outlined);
      expect(toggle, asr ? findsOneWidget : findsNothing);
      expect(speak, tts ? findsOneWidget : findsNothing);
      expect(find.byType(TextField), findsOneWidget);
      if (tts) {
        await tester.tap(speak);
        await tester.pumpAndSettle();
        expect(player.playCount, 1);
      }
      if (asr) {
        await tester.tap(toggle);
        await tester.pumpAndSettle();
        expect(find.byKey(const ValueKey('voice-hold-bar')), findsOneWidget);
      }
    });
  }

  testWidgets('0-Tab 单信息流首页无底栏，顶栏待定胶囊可拉起并手势下滑关闭事项抽屉', (tester) async {
    final repo = ThreadDemoRepository(decisionDelay: Duration.zero);
    addTearDown(repo.dispose);
    await tester.pumpWidget(
      ProviderScope(
        overrides: [feedRepositoryProvider.overrideWithValue(repo)],
        child: MaterialApp(
          theme: buildXwTheme(Brightness.dark),
          home: const ThreadScreen(),
        ),
      ),
    );
    await tester.pumpAndSettle();

    // 无底部 TabBar，输入框常驻底部。
    expect(find.byType(TextField), findsOneWidget);
    expect(find.byKey(const ValueKey('header-pending-pill')), findsOneWidget);
    expect(find.byKey(const ValueKey('header-settings-btn')), findsOneWidget);

    // 点顶栏待定胶囊拉起事项抽屉。
    await tester.tap(find.byKey(const ValueKey('header-pending-pill')));
    await tester.pumpAndSettle();
    expect(find.text('事项'), findsOneWidget);
    expect(find.text('逐张处理'), findsOneWidget);

    // 从顶部拖拽条向下滑动，可直接关闭抽屉。
    await tester.drag(find.text('事项'), const Offset(0, 460));
    await tester.pumpAndSettle();
    expect(find.text('逐张处理'), findsNothing);
  });

  testWidgets('空输入显示按住说话麦克风，输入文字切换为发送箭头，语音控制器支持按住/取消/朗读', (tester) async {
    final repo = ThreadDemoRepository(decisionDelay: Duration.zero);
    final voiceApi = _FakeVoiceApi();
    final recorder = _FakeRecorder();
    final player = _FakePlayer();
    addTearDown(repo.dispose);
    addTearDown(player.dispose);

    final container = ProviderContainer(
      overrides: [
        feedRepositoryProvider.overrideWithValue(repo),
        voiceApiProvider.overrideWithValue(voiceApi),
        voiceRecorderProvider.overrideWithValue(recorder),
        voicePlayerProvider.overrideWithValue(player),
      ],
    );
    addTearDown(container.dispose);

    await tester.pumpWidget(
      UncontrolledProviderScope(
        container: container,
        child: MaterialApp(
          theme: buildXwTheme(Brightness.dark),
          home: const ThreadScreen(),
        ),
      ),
    );
    await tester.pumpAndSettle();

    // 默认文字模式：左侧显示语音切换键，右侧空输入时显示附件「+」，不显示发送箭头。
    expect(find.byKey(const ValueKey('voice-mode-toggle')), findsOneWidget);
    expect(find.byIcon(Icons.graphic_eq_rounded), findsOneWidget);
    expect(find.byIcon(Icons.add_rounded), findsOneWidget);
    expect(find.byIcon(Icons.arrow_upward_rounded), findsNothing);

    // 输入文字后右侧出现发送箭头，附件「+」仍保留方便继续添加。
    await tester.enterText(find.byType(TextField), '测试文字');
    await tester.pump();
    expect(find.byIcon(Icons.arrow_upward_rounded), findsOneWidget);
    expect(find.byIcon(Icons.add_rounded), findsOneWidget);

    // 清空后点击左侧切换键，进入微信式语音模式：中间显示全宽「按住 转文字」大条，左侧变为键盘图标。
    await tester.enterText(find.byType(TextField), '');
    await tester.pump();
    await tester.tap(find.byKey(const ValueKey('voice-mode-toggle')));
    await tester.pumpAndSettle();
    expect(find.byKey(const ValueKey('voice-hold-bar')), findsOneWidget);
    expect(find.text('按住 转文字'), findsOneWidget);
    expect(find.byIcon(Icons.keyboard_alt_outlined), findsOneWidget);
    expect(find.byType(TextField), findsNothing);

    // 再次点击左侧切换键，切回键盘文字输入模式。
    await tester.tap(find.byKey(const ValueKey('voice-mode-toggle')));
    await tester.pumpAndSettle();
    expect(find.byType(TextField), findsOneWidget);
    expect(find.byKey(const ValueKey('voice-hold-bar')), findsNothing);

    // 验证 TTS 朗读与停止切换。
    final vc = container.read(voiceControllerProvider.notifier);
    await vc.refreshStatus();
    await vc.toggleSpeak('m1', '鱼缸灯已关闭');
    expect(voiceApi.speakCalls, 1);
    expect(player.playCount, 1);
    expect(container.read(voiceControllerProvider).playingMessageId, 'm1');
    await vc.toggleSpeak('m1', '鱼缸灯已关闭');
    expect(player.stopCount, 1);
    expect(container.read(voiceControllerProvider).playingMessageId, isNull);

    // 验证自动朗读开关同步到服务端。
    expect(container.read(voiceControllerProvider).autoSpeakOnVoice, isTrue);
    await vc.setAutoSpeakOnVoice(false);
    expect(voiceApi.setAutoSpeakCalls, [false]);
    expect(container.read(voiceControllerProvider).autoSpeakOnVoice, isFalse);
    await vc.refreshStatus();
    expect(container.read(voiceControllerProvider).autoSpeakOnVoice, isFalse);
  });
}
