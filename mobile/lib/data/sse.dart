import 'dart:async';
import 'dart:convert';

/// 把 text/event-stream 字节流解码成每条事件的 data 文本（多行 data 以 \n 连接）。
/// 注释行（`: heartbeat`）、`retry:`、`event:`、`id:` 一律忽略：hub 的事件只用 data。
Stream<String> decodeSse(Stream<List<int>> bytes) async* {
  final buffer = <String>[];
  await for (final line in bytes.transform(utf8.decoder).transform(const LineSplitter())) {
    if (line.isEmpty) {
      if (buffer.isNotEmpty) {
        yield buffer.join('\n');
        buffer.clear();
      }
      continue;
    }
    if (line.startsWith(':')) continue;
    if (line.startsWith('data:')) {
      final value = line.substring(5);
      buffer.add(value.startsWith(' ') ? value.substring(1) : value);
    }
  }
  if (buffer.isNotEmpty) yield buffer.join('\n');
}
