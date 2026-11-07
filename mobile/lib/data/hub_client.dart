import 'dart:async';
import 'dart:convert';

import 'package:http/http.dart' as http;

import '../contract/app_contract.dart';
import 'sse.dart';

/// 一次配对得到的连接信息（ADR 第 4 节）。
class HubConnection {
  const HubConnection({required this.baseUrl, required this.token});

  final Uri baseUrl;
  final String token;
}

sealed class HubException implements Exception {
  const HubException(this.message);
  final String message;
  @override
  String toString() => message;
}

final class HubUnauthorized extends HubException {
  const HubUnauthorized() : super('配对已失效，请在电脑上重新生成二维码');
}

final class HubIncompatible extends HubException {
  const HubIncompatible(this.meta) : super('这台 hub 的版本和 App 不兼容，请先升级玄武');
  final AppMeta meta;
}

final class HubRequestFailed extends HubException {
  const HubRequestFailed(this.status, String message) : super(message);
  final int status;
}

/// hub 的 HTTP 客户端：所有请求带 bearer token，路径都在 `/api/app/*` 下（run 视图额外用 `/api/runs/*`）。
class HubClient {
  HubClient(this.connection, {http.Client? client}) : _client = client ?? http.Client();

  final HubConnection connection;
  final http.Client _client;

  Map<String, String> get _headers => {
        'Authorization': 'Bearer ${connection.token}',
        'Accept': 'application/json',
      };

  Uri _uri(String path, [Map<String, String>? query]) =>
      connection.baseUrl.replace(path: '${connection.baseUrl.path.replaceAll(RegExp(r'/$'), '')}$path', queryParameters: query);

  Future<Json> getJson(String path, {Map<String, String>? query}) async {
    final request = http.Request('GET', _uri(path, query))..headers.addAll(_headers)..followRedirects = false;
    final response = await http.Response.fromStream(await _client.send(request));
    return _decode(response);
  }

  Future<Json> postJson(String path, Json body) async {
    final request = http.Request('POST', _uri(path))
      ..headers.addAll({..._headers, 'Content-Type': 'application/json'})
      ..followRedirects = false
      ..body = jsonEncode(body);
    final response = await http.Response.fromStream(await _client.send(request));
    return _decode(response);
  }

  /// 握手：连接后先调，hub 不支持 app.v1 时抛 [HubIncompatible]。
  Future<AppMeta> checkMeta() async {
    final meta = AppMeta.fromJson(await getJson('/api/app/meta'));
    if (!meta.compatible) throw HubIncompatible(meta);
    return meta;
  }

  /// 订阅 SSE，返回每条事件的 data 文本。断线由调用方决定是否重连。
  Stream<String> openEventStream(String path) async* {
    final request = http.Request('GET', _uri(path))
      ..followRedirects = false
      ..headers.addAll({..._headers, 'Accept': 'text/event-stream', 'Cache-Control': 'no-cache'});
    final response = await _client.send(request);
    if (response.statusCode == 401) throw const HubUnauthorized();
    if (response.statusCode != 200) throw HubRequestFailed(response.statusCode, 'event stream failed: ${response.statusCode}');
    yield* decodeSse(response.stream);
  }

  void close() => _client.close();

  Json _decode(http.Response response) {
    if (response.statusCode == 401) throw const HubUnauthorized();
    if (response.statusCode < 200 || response.statusCode >= 300) {
      throw HubRequestFailed(response.statusCode, 'hub ${response.statusCode}: ${response.body.length > 200 ? response.body.substring(0, 200) : response.body}');
    }
    final decoded = jsonDecode(utf8.decode(response.bodyBytes));
    if (decoded is Map<String, Object?>) return decoded;
    throw const FormatException('hub response is not a JSON object');
  }
}
