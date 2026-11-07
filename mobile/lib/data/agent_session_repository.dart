import 'dart:convert';

import 'package:flutter/services.dart';

import '../contract/agent_session_contract.dart';
import '../contract/app_contract.dart';
import 'hub_client.dart';

/// 只读会话页的数据（ADR 2.11）。页面开着时定时重拉，新的一轮会自己出现。
abstract interface class AgentSessionRepository {
  Stream<AgentSession> watch(String id);
}

class HubAgentSessionRepository implements AgentSessionRepository {
  HubAgentSessionRepository(this.client, {this.interval = const Duration(seconds: 5)});
  final HubClient client;
  final Duration interval;

  @override
  Stream<AgentSession> watch(String id) async* {
    final path = '/api/app/agent-sessions/${Uri.encodeComponent(id)}';
    while (true) {
      try {
        yield AgentSession.fromJson(await client.getJson(path));
      } on HubUnauthorized {
        rethrow;
      } on HubRequestFailed catch (e) {
        if (e.status == 404) rethrow;
      } on Object {
        /* Transient network error: keep the last snapshot and retry. */
      }
      await Future<void>.delayed(interval);
    }
  }
}

class DemoAgentSessionRepository implements AgentSessionRepository {
  DemoAgentSessionRepository({this.session});
  final AgentSession? session;
  @override
  Stream<AgentSession> watch(String id) async* {
    yield session ??
        AgentSession.fromJson(jsonDecode(await rootBundle.loadString('contract/fixtures/agent_session.json')) as Json);
  }
}
