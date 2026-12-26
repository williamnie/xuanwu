import 'dart:async';
import 'dart:io';
import 'dart:typed_data';

import 'package:audioplayers/audioplayers.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:path_provider/path_provider.dart';
import 'package:record/record.dart';

import '../app/providers.dart';
import '../data/hub_client.dart';
import '../l10n/l10n.dart';

class VoiceStatus {
  const VoiceStatus({
    this.asrEnabled = false,
    this.ttsEnabled = false,
    this.asrModel = '',
    this.ttsModel = '',
    this.ttsVoice = '',
    this.autoSpeak = true,
  });

  final bool asrEnabled;
  final bool ttsEnabled;
  final String asrModel;
  final String ttsModel;
  final String ttsVoice;
  final bool autoSpeak;

  factory VoiceStatus.fromJson(Map<String, Object?> json) => VoiceStatus(
        asrEnabled: json['asr_enabled'] == true,
        ttsEnabled: json['tts_enabled'] == true,
        asrModel: (json['asr_model'] as String? ?? '').trim(),
        ttsModel: (json['tts_model'] as String? ?? '').trim(),
        ttsVoice: (json['tts_voice'] as String? ?? '').trim(),
        autoSpeak: json['auto_speak'] != false,
      );
}

abstract interface class VoiceApi {
  Future<VoiceStatus> status();
  Future<bool> setAutoSpeak(bool value);
  Future<String> transcribe(String filePath, {String? language});
  Future<Uint8List> speak(String text);
}

class HubVoiceApi implements VoiceApi {
  HubVoiceApi(this._client);
  final HubClient _client;

  @override
  Future<VoiceStatus> status() async {
    final res = await _client.getJson('/api/app/voice/status');
    return VoiceStatus.fromJson(res);
  }

  @override
  Future<bool> setAutoSpeak(bool value) async {
    final res = await _client.postJson('/api/app/voice/preferences', {'auto_speak': value});
    return res['auto_speak'] != false;
  }

  @override
  Future<String> transcribe(String filePath, {String? language}) async {
    final filename = filePath.split(Platform.pathSeparator).last;
    final res = await _client.postFile('/api/app/voice/transcribe', filePath, filename.isEmpty ? 'voice.m4a' : filename);
    return (res['text'] as String? ?? '').trim();
  }

  @override
  Future<Uint8List> speak(String text) => _client.postBytes('/api/app/voice/speak', {'text': text});
}

abstract interface class VoiceRecorderAdapter {
  Future<bool> hasPermission();
  Future<void> start(String path);
  Future<String?> stop();
  Future<void> cancel();
  Future<void> dispose();
}

class RecordVoiceAdapter implements VoiceRecorderAdapter {
  final AudioRecorder _recorder = AudioRecorder();

  @override
  Future<bool> hasPermission() => _recorder.hasPermission();

  @override
  Future<void> start(String path) => _recorder.start(
        const RecordConfig(encoder: AudioEncoder.aacLc, bitRate: 64000, sampleRate: 16000),
        path: path,
      );

  @override
  Future<String?> stop() => _recorder.stop();

  @override
  Future<void> cancel() => _recorder.cancel();

  @override
  Future<void> dispose() => _recorder.dispose();
}

abstract interface class VoicePlayerAdapter {
  Stream<void> get onComplete;
  Future<void> playBytes(Uint8List bytes);
  Future<void> stop();
  Future<void> dispose();
}

class AudioPlayersVoiceAdapter implements VoicePlayerAdapter {
  final AudioPlayer _player = AudioPlayer();

  @override
  Stream<void> get onComplete => _player.onPlayerComplete;

  @override
  Future<void> playBytes(Uint8List bytes) => _player.play(BytesSource(bytes));

  @override
  Future<void> stop() => _player.stop();

  @override
  Future<void> dispose() => _player.dispose();
}

final voiceApiProvider = Provider<VoiceApi?>((ref) {
  if (demoMode) return null;
  final connection = ref.watch(hubConnectionProvider);
  if (connection == null) return null;
  final client = HubClient(connection);
  ref.onDispose(client.close);
  return HubVoiceApi(client);
});

final voiceRecorderProvider = Provider<VoiceRecorderAdapter>((ref) {
  final adapter = RecordVoiceAdapter();
  ref.onDispose(adapter.dispose);
  return adapter;
});

final voicePlayerProvider = Provider<VoicePlayerAdapter>((ref) {
  final adapter = AudioPlayersVoiceAdapter();
  ref.onDispose(adapter.dispose);
  return adapter;
});

enum VoiceRecordPhase { idle, recording, cancelling, transcribing }

class VoiceState {
  const VoiceState({
    this.status = const VoiceStatus(),
    this.phase = VoiceRecordPhase.idle,
    this.playingMessageId,
    this.autoSpeakOnVoice = true,
    this.supported = true,
    this.error,
  });

  /// 这台玄武有没有语音；没有就收起入口，以后有了会自己出来。
  final bool supported;

  final VoiceStatus status;
  final VoiceRecordPhase phase;
  final String? playingMessageId;
  final bool autoSpeakOnVoice;
  final String? error;

  VoiceState copyWith({
    VoiceStatus? status,
    VoiceRecordPhase? phase,
    Object? playingMessageId = _sentinel,
    bool? autoSpeakOnVoice,
    bool? supported,
    Object? error = _sentinel,
  }) =>
      VoiceState(
        status: status ?? this.status,
        phase: phase ?? this.phase,
        playingMessageId: identical(playingMessageId, _sentinel) ? this.playingMessageId : playingMessageId as String?,
        autoSpeakOnVoice: autoSpeakOnVoice ?? this.autoSpeakOnVoice,
        supported: supported ?? this.supported,
        error: identical(error, _sentinel) ? this.error : error as String?,
      );
}

const _sentinel = Object();

class VoiceController extends Notifier<VoiceState> {
  StreamSubscription<void>? _completeSub;
  String? _currentFile;

  @override
  VoiceState build() {
    final player = ref.watch(voicePlayerProvider);
    _completeSub?.cancel();
    _completeSub = player.onComplete.listen((_) {
      if (state.playingMessageId != null) {
        state = state.copyWith(playingMessageId: null);
      }
    });
    ref.onDispose(() => _completeSub?.cancel());
    final api = ref.watch(voiceApiProvider);
    if (api != null) {
      Future.microtask(refreshStatus);
    }
    return const VoiceState();
  }

  Future<void> refreshStatus() async {
    final api = ref.read(voiceApiProvider);
    if (api == null) return;
    try {
      final status = await api.status();
      state = state.copyWith(status: status, autoSpeakOnVoice: status.autoSpeak, supported: true, error: null);
    } catch (error) {
      if (error is HubRequestFailed && error.status == 404) state = state.copyWith(supported: false);
    }
  }

  Future<void> setAutoSpeakOnVoice(bool value) async {
    state = state.copyWith(autoSpeakOnVoice: value);
    if (demoMode) return;
    final api = ref.read(voiceApiProvider);
    if (api == null) return;
    try {
      final saved = await api.setAutoSpeak(value);
      state = state.copyWith(
        autoSpeakOnVoice: saved,
        status: VoiceStatus(
          asrEnabled: state.status.asrEnabled,
          ttsEnabled: state.status.ttsEnabled,
          asrModel: state.status.asrModel,
          ttsModel: state.status.ttsModel,
          ttsVoice: state.status.ttsVoice,
          autoSpeak: saved,
        ),
      );
    } catch (_) {
      // 旧 hub 无 /api/app/voice/preferences 时保留本机本次会话的选择。
    }
  }

  Future<bool> startRecording() async {
    if (state.phase != VoiceRecordPhase.idle) return false;
    final api = ref.read(voiceApiProvider);
    if (api == null && !demoMode) {
      state = state.copyWith(error: tr('m.v04.voice.err_disconnected'));
      return false;
    }
    if (!demoMode && !state.status.asrEnabled) {
      await refreshStatus();
      if (!state.status.asrEnabled) {
        state = state.copyWith(error: tr('m.v04.voice.err_no_asr'));
        return false;
      }
    }
    await stopSpeaking();
    if (demoMode) {
      state = state.copyWith(phase: VoiceRecordPhase.recording, error: null);
      return true;
    }
    final recorder = ref.read(voiceRecorderProvider);
    final allowed = await recorder.hasPermission();
    if (!allowed) {
      state = state.copyWith(error: tr('m.v04.voice.err_no_mic'));
      return false;
    }
    final dir = await getTemporaryDirectory();
    final path = '${dir.path}${Platform.pathSeparator}xw_voice_${DateTime.now().millisecondsSinceEpoch}.m4a';
    _currentFile = path;
    await recorder.start(path);
    state = state.copyWith(phase: VoiceRecordPhase.recording, error: null);
    return true;
  }

  void setCancelling(bool cancelling) {
    if (state.phase != VoiceRecordPhase.recording && state.phase != VoiceRecordPhase.cancelling) return;
    final next = cancelling ? VoiceRecordPhase.cancelling : VoiceRecordPhase.recording;
    if (next != state.phase) state = state.copyWith(phase: next);
  }

  /// 松手：若处于 cancelling 则丢弃；否则上传 ASR 返回识别后的文字。
  Future<String?> finishRecording() async {
    if (state.phase != VoiceRecordPhase.recording && state.phase != VoiceRecordPhase.cancelling) return null;
    final cancelled = state.phase == VoiceRecordPhase.cancelling;
    if (demoMode) {
      state = state.copyWith(phase: VoiceRecordPhase.idle);
      return cancelled ? null : tr('m.v04.voice.demo_sample');
    }
    final recorder = ref.read(voiceRecorderProvider);
    if (cancelled) {
      await recorder.cancel();
      _deleteTempFile(_currentFile);
      _currentFile = null;
      state = state.copyWith(phase: VoiceRecordPhase.idle);
      return null;
    }
    state = state.copyWith(phase: VoiceRecordPhase.transcribing);
    String? path;
    try {
      path = await recorder.stop() ?? _currentFile;
      if (path == null || path.isEmpty) {
        state = state.copyWith(phase: VoiceRecordPhase.idle, error: tr('m.v04.voice.err_too_short'));
        return null;
      }
      final api = ref.read(voiceApiProvider);
      if (api == null) {
        state = state.copyWith(phase: VoiceRecordPhase.idle, error: tr('m.v04.voice.err_disconnected'));
        return null;
      }
      final text = await api.transcribe(path);
      state = state.copyWith(phase: VoiceRecordPhase.idle, error: text.isEmpty ? tr('m.v04.voice.err_empty') : null);
      return text.isEmpty ? null : text;
    } catch (error) {
      state = state.copyWith(phase: VoiceRecordPhase.idle, error: userFacingError(error));
      return null;
    } finally {
      _deleteTempFile(path ?? _currentFile);
      _currentFile = null;
    }
  }

  Future<void> toggleSpeak(String messageId, String text) async {
    if (state.playingMessageId == messageId) {
      await stopSpeaking();
      return;
    }
    await stopSpeaking();
    final cleaned = text.trim();
    if (cleaned.isEmpty) return;
    if (demoMode) {
      state = state.copyWith(playingMessageId: messageId, error: null);
      Future.delayed(const Duration(seconds: 2), () {
        if (state.playingMessageId == messageId) {
          state = state.copyWith(playingMessageId: null);
        }
      });
      return;
    }
    final api = ref.read(voiceApiProvider);
    if (api == null) return;
    if (!state.status.ttsEnabled) {
      await refreshStatus();
      if (!state.status.ttsEnabled) {
        state = state.copyWith(error: tr('m.v04.voice.err_no_tts'));
        return;
      }
    }
    state = state.copyWith(playingMessageId: messageId, error: null);
    try {
      final bytes = await api.speak(cleaned);
      if (state.playingMessageId != messageId) return;
      await ref.read(voicePlayerProvider).playBytes(bytes);
    } catch (error) {
      state = state.copyWith(playingMessageId: null, error: userFacingError(error));
    }
  }

  Future<void> stopSpeaking() async {
    if (state.playingMessageId == null) return;
    state = state.copyWith(playingMessageId: null);
    if (!demoMode) {
      try {
        await ref.read(voicePlayerProvider).stop();
      } catch (_) {}
    }
  }

  void clearError() {
    if (state.error != null) state = state.copyWith(error: null);
  }

  void _deleteTempFile(String? path) {
    if (path == null || path.isEmpty) return;
    try {
      final file = File(path);
      if (file.existsSync()) file.deleteSync();
    } catch (_) {}
  }
}

final voiceControllerProvider = NotifierProvider<VoiceController, VoiceState>(VoiceController.new);
