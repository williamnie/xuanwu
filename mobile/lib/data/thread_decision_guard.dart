import 'dart:convert';

import 'package:flutter_secure_storage/flutter_secure_storage.dart';

import 'feed_repository.dart';
import '../l10n/l10n.dart';

/// 对外决定在发 POST 之前先占位。程序在写出请求后退出也不会误发第二遍。
/// 安全存储只保留 hub origin、卡片 ID 和版本，不保存令牌、正文或去向。
class ThreadDecisionGuard {
  ThreadDecisionGuard._(this._origin, this._storage) : _generation = _pairingGeneration;

  static const _key = 'xuanwu.thread.pending_decisions.v1';
  static final _byRepo = Expando<ThreadDecisionGuard>();
  static int _pairingGeneration = 0;
  static Future<void>? _tail;

  final int _generation;
  final String? _origin;
  final FlutterSecureStorage? _storage;
  Map<String, String> _memory = {};

  static ThreadDecisionGuard forRepository(FeedRepository repo) => _byRepo[repo] ??= repo is HubFeedRepository
      ? ThreadDecisionGuard._(repo.client.connection.baseUrl.origin, const FlutterSecureStorage())
      : ThreadDecisionGuard._(null, null);

  // 同一进程的 guard 和配对更新共享一个队列，迟到的旧请求不能覆盖新配对的标记。
  static Future<T> _serial<T>(Future<T> Function() body) {
    final previous = _tail;
    final result = previous == null ? Future<T>.sync(body) : previous.then((_) => body());
    late final Future<void> tail;
    void finish() {
      if (identical(tail, _tail)) _tail = null;
    }

    tail = result.then<void>((_) => finish(), onError: (Object _) => finish());
    _tail = tail;
    return result;
  }

  static Future<void> changePairing(FlutterSecureStorage storage, Future<void> Function() change) {
    return _serial(() async {
      await change();
      _pairingGeneration++;
      await storage.delete(key: _key);
    });
  }

  Future<Map<String, String>> _read() async {
    final storage = _storage;
    if (storage == null) return Map.of(_memory);
    if (_generation != _pairingGeneration) throw StateError(tr('m.data.thread_decision_guard.1'));
    final raw = await storage.read(key: _key);
    if (raw == null) return {};
    final ledger = jsonDecode(raw) as Map<String, dynamic>;
    if (ledger['origin'] != _origin) return {};
    return Map<String, String>.from(ledger['cards'] as Map);
  }

  Future<void> _write(Map<String, String> cards) async {
    final storage = _storage;
    if (storage == null) {
      _memory = cards;
    } else if (cards.isEmpty) {
      await storage.delete(key: _key);
    } else {
      await storage.write(key: _key, value: jsonEncode({'origin': _origin, 'cards': cards}));
    }
  }

  Future<Map<String, String>> restore() => _serial(_read);

  Future<void> reserve(String id, String version) {
    return _serial(() async {
      final cards = await _read();
      // 同一 ID 即使换了版本，旧操作也可能已经对外生效。
      if (cards.containsKey(id)) throw StateError(tr('m.data.thread_decision_guard.2'));
      cards[id] = version;
      await _write(cards);
    });
  }

  Future<void> release(String id, String version) {
    return _serial(() async {
      final cards = await _read();
      if (cards[id] != version) return;
      cards.remove(id);
      await _write(cards);
    });
  }
}
