import 'dart:async';
import 'dart:typed_data';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:xuanwu_mobile/app/providers.dart';
import 'package:xuanwu_mobile/data/thread_demo_repository.dart';
import 'package:xuanwu_mobile/design/theme.dart';
import 'package:xuanwu_mobile/features/thread/thread_screen.dart';
import 'package:xuanwu_mobile/state/voice_state.dart';

class _FakeVoiceApi implements VoiceApi {
  int transcribeCalls = 0;
  int speakCalls = 0;
  String nextText = '把客厅鱼缸灯调暗一点';

  @override
  Future<VoiceStatus> status() async => const VoiceStatus(asrEnabled: true, ttsEnabled: true);

  @override
  Future<String> transcribe(String filePath, {String? language}) async {
    transcribeCalls++;
    return nextText;
  }

  @override
  Future<Uint8List> speak(String text) async {
    speakCalls++;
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

void main() {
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

    // 空输入时显示麦克风按住说话按钮。
    expect(find.byIcon(Icons.mic_none_rounded), findsOneWidget);
    expect(find.byIcon(Icons.arrow_upward_rounded), findsNothing);

    // 输入文字后切换为发送箭头。
    await tester.enterText(find.byType(TextField), '测试文字');
    await tester.pump();
    expect(find.byIcon(Icons.arrow_upward_rounded), findsOneWidget);
    expect(find.byIcon(Icons.mic_none_rounded), findsNothing);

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
  });
}
