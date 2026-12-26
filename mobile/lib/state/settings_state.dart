import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../app/providers.dart';
import '../contract/app_contract.dart';
import '../data/hub_client.dart';
import 'assistant_name.dart';

/// 「我」里的设置：玄武主动回合的频率、以后都允许的命令程序（ADR-0099 2.7 修订 2026-11-11）。
/// 页面不直接发请求：经这里的 [AppSettingsApi]，测试可替换。
abstract class AppSettingsApi {
  Future<AppSettings> load();
  Future<AppSettings> updateProactive(Json patch);
  Future<AppSettings> revokeProgram(String program);
  Future<AppSettings> updateSessionNotify(SessionNotify mode);
  Future<AppSettings> updateAssistantName(String name);
}

class HubAppSettingsApi implements AppSettingsApi {
  HubAppSettingsApi(this.connection);
  final HubConnection connection;

  Future<AppSettings> _run(Future<Json> Function(HubClient client) call) async {
    final client = HubClient(connection);
    try {
      return AppSettings.fromJson(await call(client));
    } finally {
      client.close();
    }
  }

  @override
  Future<AppSettings> load() => _run((client) => client.getJson('/api/app/settings'));
  @override
  Future<AppSettings> updateProactive(Json patch) => _run((client) => client.postJson('/api/app/settings/proactive', patch));
  @override
  Future<AppSettings> revokeProgram(String program) =>
      _run((client) => client.postJson('/api/app/settings/host-shell/revoke', {'program': program}));
  @override
  Future<AppSettings> updateSessionNotify(SessionNotify mode) =>
      _run((client) => client.postJson('/api/app/settings/session-notify', {'session_notify': mode.wire}));
  @override
  Future<AppSettings> updateAssistantName(String name) =>
      _run((client) => client.postJson('/api/app/settings/assistant-name', {'assistant_name': name}));
}

final appSettingsApiProvider = Provider<AppSettingsApi?>((ref) {
  final connection = ref.watch(hubConnectionProvider);
  return connection == null ? null : HubAppSettingsApi(connection);
});

/// 页面看到的状态：最近一次成功读到的设置、是否在提交、最近一次失败（失败时保留原设置）。
class SettingsView {
  const SettingsView(this.settings, {this.busy = false, this.error});
  final AppSettings settings;
  final bool busy;
  final Object? error;
}

class AppSettingsController extends AsyncNotifier<SettingsView?> {
  @override
  Future<SettingsView?> build() async {
    final api = ref.watch(appSettingsApiProvider);
    final AppSettings? settings;
    try {
      settings = await api?.load();
    } on HubRequestFailed catch (error) {
      // 这台玄武没有这些设置：整块收起，不当成出错。
      if (error.status == 404) return null;
      rethrow;
    }
    if (settings != null && ref.mounted) ref.read(assistantNameProvider.notifier).set(settings.assistantName);
    return settings == null ? null : SettingsView(settings);
  }

  Future<void> _apply(Future<AppSettings> Function(AppSettingsApi api) call) async {
    final api = ref.read(appSettingsApiProvider);
    final view = state.value;
    if (api == null || view == null || view.busy) return;
    state = AsyncData(SettingsView(view.settings, busy: true));
    try {
      final next = await call(api);
      if (!ref.mounted) return;
      state = AsyncData(SettingsView(next));
      ref.read(assistantNameProvider.notifier).set(next.assistantName);
    } catch (error) {
      if (ref.mounted) state = AsyncData(SettingsView(view.settings, error: error));
    }
  }

  Future<void> updateProactive(Json patch) => _apply((api) => api.updateProactive(patch));
  Future<void> revokeProgram(String program) => _apply((api) => api.revokeProgram(program));
  Future<void> updateSessionNotify(SessionNotify mode) => _apply((api) => api.updateSessionNotify(mode));
  Future<void> updateAssistantName(String name) => _apply((api) => api.updateAssistantName(name));
}

final appSettingsControllerProvider =
    AsyncNotifierProvider<AppSettingsController, SettingsView?>(AppSettingsController.new);
