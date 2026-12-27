import 'dart:async';
import 'dart:convert';
import 'dart:typed_data';

import 'package:http/http.dart' as http;

import '../contract/app_contract.dart';
import 'sse.dart';
import '../l10n/l10n.dart';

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
  HubUnauthorized() : super(tr('m.data.hub_client.1'));
}

final class HubIncompatible extends HubException {
  HubIncompatible(this.meta) : super(tr('m.data.hub_client.2'));
  final AppMeta meta;
}

final class HubRequestFailed extends HubException {
  const HubRequestFailed(this.status, String message) : super(message);
  final int status;

  /// 把 hub 的失败响应变成一句给人看的话：不带状态码之外的原始正文，避免把 JSON 堆到屏幕上。
  factory HubRequestFailed.fromResponse(int status, String body) => HubRequestFailed(status, hubFailureMessage(status, body));
}

/// hub 返回的 `{message}` 只在 4xx（请求本身的问题，如「已经处理过了」）时展示；5xx 一律用固定文案。
String hubFailureMessage(int status, String body) {
  if (status == 502 || status == 503 || status == 504) return tr('m.data.hub_client.3');
  if (status >= 500) return tr('m.data.hub_client.4', {'status': status});
  if (status == 404) return tr('m.data.hub_client.5');
  if (status == 409) return tr('m.data.hub_client.6');
  return hubBusinessMessage(body, maxLength: 60) ?? tr('m.data.hub_client.7', {'status': status});
}

/// 只展示 hub 面向用户的短句，不把校验堆栈或原始响应当成原因。
String? hubBusinessMessage(String body, {int maxLength = 200}) {
  try {
    final decoded = jsonDecode(body);
    if (decoded is Map && decoded['message'] is String) {
      final message = (decoded['message'] as String).trim();
      if (message.length <= maxLength && !message.contains('\n') &&
          RegExp(r'[\u4e00-\u9fff]').hasMatch(message)) {
        return message;
      }
    }
  } on FormatException { /* 非 JSON 响应用端点的通用文案。 */ }
  return null;
}

/// 任意错误 → 一句短提示。网络层异常（断网、超时）不暴露原文。
String userFacingError(Object error) => switch (error) {
      HubException(:final message) => message,
      FormatException() => tr('m.data.hub_client.8'),
      _ => tr('m.data.hub_client.9'),
    };

/// hub 的 HTTP 客户端：所有请求带 bearer token，路径都在 `/api/app/*` 下（run 视图额外用 `/api/runs/*`）。
class HubClient {
  HubClient(this.connection, {http.Client? client}) : _client = client ?? http.Client();

  final HubConnection connection;
  final http.Client _client;

  Map<String, String> get _headers => {
        'Authorization': 'Bearer ${connection.token}',
        'Accept': 'application/json',
      };

  Uri _uri(String path, [Map<String, String>? query]) => hubUri(connection, path, query);

  Future<Json> getJson(String path, {Map<String, String>? query, Duration? timeout}) async {
    final abort = Completer<void>();
    final timer = timeout == null ? null : Timer(timeout, abort.complete);
    final request = http.AbortableRequest('GET', _uri(path, query), abortTrigger: abort.future)
      ..headers.addAll(_headers)..followRedirects = false;
    try {
      return _decode(await http.Response.fromStream(await _client.send(request)));
    } finally { timer?.cancel(); }
  }

  Future<Json> postJson(String path, Json body, {
    String Function(int, String) failureMessage = hubFailureMessage,
  }) async {
    final request = http.Request('POST', _uri(path))
      ..headers.addAll({..._headers, 'Content-Type': 'application/json'})
      ..followRedirects = false
      ..body = jsonEncode(body);
    final response = await http.Response.fromStream(await _client.send(request));
    return _decode(response, failureMessage: failureMessage);
  }

  /// POST JSON 并返回二进制响应（如 TTS 语音流 audio/mpeg）。
  Future<Uint8List> postBytes(
    String path,
    Json body, {
    Duration timeout = const Duration(seconds: 45),
    String Function(int, String) failureMessage = hubFailureMessage,
  }) async {
    final request = http.Request('POST', _uri(path))
      ..headers.addAll({..._headers, 'Content-Type': 'application/json', 'Accept': 'audio/mpeg, application/octet-stream'})
      ..followRedirects = false
      ..body = jsonEncode(body);
    final response = await http.Response.fromStream(await _client.send(request).timeout(timeout));
    if (response.statusCode == 401) throw HubUnauthorized();
    if (response.statusCode < 200 || response.statusCode >= 300) {
      throw HubRequestFailed(
        response.statusCode,
        failureMessage(response.statusCode, utf8.decode(response.bodyBytes, allowMalformed: true)),
      );
    }
    return response.bodyBytes;
  }

  /// 上传一个文件（multipart 的 file 字段）。读附件内容用 [hubUri] + [hubAuthHeaders]。
  Future<Json> postFile(String path, String filePath, String filename, {Duration timeout = const Duration(minutes: 2)}) async {
    final request = http.MultipartRequest('POST', _uri(path))
      ..headers.addAll(_headers)
      ..followRedirects = false
      ..files.add(await http.MultipartFile.fromPath('file', filePath, filename: filename));
    final response = await http.Response.fromStream(await _client.send(request).timeout(timeout));
    return _decode(response);
  }


  /// POST JSON 并以 SSE 流式接收响应；兼容旧版 hub 返回普通 JSON。
  Stream<String> postEventStream(
    String path,
    Json body, {
    Duration? handshakeTimeout,
    Duration? idleTimeout,
    String? idempotencyKey,
    String Function(int, String) failureMessage = hubFailureMessage,
  }) async* {
    final abort = Completer<void>();
    final handshake = handshakeTimeout == null ? null : Timer(handshakeTimeout, abort.complete);
    final request = http.AbortableRequest('POST', _uri(path), abortTrigger: abort.future)
      ..followRedirects = false
      ..headers.addAll({
        ..._headers,
        'Content-Type': 'application/json',
        'Accept': 'text/event-stream, application/json',
        'Cache-Control': 'no-cache',
        'Idempotency-Key': ?idempotencyKey,
      })
      ..body = jsonEncode(body);
    final http.StreamedResponse response;
    try {
      response = await _client.send(request);
    } finally { handshake?.cancel(); }
    if (response.statusCode == 401) throw HubUnauthorized();
    if (response.statusCode < 200 || response.statusCode >= 300) {
      final text = utf8.decode(await response.stream.toBytes(), allowMalformed: true);
      throw HubRequestFailed(response.statusCode, failureMessage(response.statusCode, text));
    }
    final contentType = (response.headers['content-type'] ?? '').toLowerCase();
    if (!contentType.contains('text/event-stream')) {
      final text = utf8.decode(await response.stream.toBytes(), allowMalformed: true).trim();
      if (text.isNotEmpty) yield text;
      return;
    }
    // 心跳注释由解码器过滤；应观测原始字节，否则长思考或工具调用期间空闲也会超时。
    yield* decodeSse(idleTimeout == null ? response.stream : response.stream.timeout(idleTimeout));
  }

  /// 握手：连接后先调，hub 不支持 app.v1 时抛 [HubIncompatible]。
  Future<AppMeta> checkMeta() async {
    final meta = AppMeta.fromJson(await getJson('/api/app/meta'));
    if (!meta.compatible) throw HubIncompatible(meta);
    // 界面文案跟 hub 的系统语言走（旧 hub 不发时保持当前语言）。
    await applyHubLanguage(meta.language);
    return meta;
  }

  /// 订阅 SSE，返回每条事件的 data 文本。断线由调用方决定是否重连。
  Stream<String> openEventStream(String path, {Duration? idleTimeout}) async* {
    final abort = Completer<void>();
    final handshake = idleTimeout == null ? null : Timer(idleTimeout, abort.complete);
    final request = http.AbortableRequest('GET', _uri(path), abortTrigger: abort.future)
      ..followRedirects = false
      ..headers.addAll({..._headers, 'Accept': 'text/event-stream', 'Cache-Control': 'no-cache'});
    final http.StreamedResponse response;
    try {
      response = await _client.send(request);
    } finally { handshake?.cancel(); }
    if (response.statusCode == 401) throw HubUnauthorized();
    if (response.statusCode != 200) throw HubRequestFailed(response.statusCode, hubFailureMessage(response.statusCode, ''));
    // 心跳注释由解码器过滤；应观测原始字节，否则空闲但健康的连接也会超时。
    yield* decodeSse(idleTimeout == null ? response.stream : response.stream.timeout(idleTimeout));
  }

  void close() => _client.close();

  Json _decode(http.Response response, {String Function(int, String) failureMessage = hubFailureMessage}) {
    if (response.statusCode == 401) throw HubUnauthorized();
    if (response.statusCode < 200 || response.statusCode >= 300) {
      throw HubRequestFailed(response.statusCode, failureMessage(response.statusCode, utf8.decode(response.bodyBytes, allowMalformed: true)));
    }
    final decoded = jsonDecode(utf8.decode(response.bodyBytes));
    if (decoded is Map<String, Object?>) return decoded;
    throw const FormatException('hub response is not a JSON object');
  }
}

/// hub 上某个路径的完整地址（保留配对串里的路径前缀）。
Uri hubUri(HubConnection connection, String path, [Map<String, String>? query]) =>
    connection.baseUrl.replace(path: '${connection.baseUrl.path.replaceAll(RegExp(r'/$'), '')}$path', queryParameters: query);

/// 读附件内容等需要的设备令牌请求头。
Map<String, String> hubAuthHeaders(HubConnection connection) => {'Authorization': 'Bearer ${connection.token}'};
