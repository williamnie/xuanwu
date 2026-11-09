import 'package:flutter_secure_storage/flutter_secure_storage.dart';

import 'hub_client.dart';
import 'thread_decision_guard.dart';

/// 桌面端二维码的内容（M1 由 hub 生成设备专用令牌）：
///   `xuanwu://pair?hub=<https 或 http 地址>&token=<设备令牌>`
/// 也接受直接粘贴的同一串文本。
HubConnection? parsePairingUri(String raw) {
  final uri = Uri.tryParse(raw.trim());
  if (uri == null || uri.scheme != 'xuanwu' || uri.host != 'pair') return null;
  final hub = Uri.tryParse(uri.queryParameters['hub'] ?? '');
  final token = (uri.queryParameters['token'] ?? '').trim();
  if (hub == null || !(hub.scheme == 'https' || hub.scheme == 'http') || hub.host.isEmpty || token.isEmpty) return null;
  if (hub.userInfo.isNotEmpty || hub.hasQuery || hub.hasFragment || (hub.path.isNotEmpty && hub.path != '/')) return null;
  if (uri.queryParametersAll['hub']?.length != 1 || uri.queryParametersAll['token']?.length != 1) return null;
  return HubConnection(baseUrl: hub, token: token);
}

/// 配对信息只存在系统安全存储里（Android Keystore / iOS 钥匙串）。
class PairingStore {
  PairingStore({FlutterSecureStorage? storage}) : _storage = storage ?? const FlutterSecureStorage();

  static const _hubKey = 'xuanwu.hub_url';
  static const _tokenKey = 'xuanwu.hub_token';

  final FlutterSecureStorage _storage;

  Future<HubConnection?> read() async {
    final hub = await _storage.read(key: _hubKey);
    final token = await _storage.read(key: _tokenKey);
    if (hub == null || token == null) return null;
    final uri = Uri.tryParse(hub);
    return uri == null ? null : HubConnection(baseUrl: uri, token: token);
  }

  Future<void> save(HubConnection connection) => ThreadDecisionGuard.changePairing(_storage, () async {
    await _storage.write(key: _hubKey, value: connection.baseUrl.toString());
    await _storage.write(key: _tokenKey, value: connection.token);
  });

  Future<void> clear() => ThreadDecisionGuard.changePairing(_storage, () async {
    await _storage.delete(key: _hubKey);
    await _storage.delete(key: _tokenKey);
  });
}
