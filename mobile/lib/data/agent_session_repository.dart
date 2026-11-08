import 'dart:convert';

import 'package:flutter/services.dart';

import '../contract/agent_session_contract.dart';
import '../contract/app_contract.dart';
import 'hub_client.dart';

/// 会话快照与幂等续聊（ADR 2.11）。页面开着时定时重拉，新轮次自动出现。
abstract interface class AgentSessionRepository {
  Stream<AgentSession> watch(String id);
  Future<SessionMessage> send(
    String id, {
    required String text,
    required String clientMessageId,
  });
}

class HubAgentSessionRepository implements AgentSessionRepository {
  HubAgentSessionRepository(
    this.client, {
    this.interval = const Duration(seconds: 5),
  });
  final HubClient client;
  final Duration interval;

  @override
  Future<SessionMessage> send(
    String id, {
    required String text,
    required String clientMessageId,
  }) async => SessionMessage.fromJson(
    await client.postJson(
      '/api/app/agent-sessions/${Uri.encodeComponent(id)}/messages',
      {'text': text, 'client_message_id': clientMessageId},
    ),
  );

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
  Future<SessionMessage> send(
    String id, {
    required String text,
    required String clientMessageId,
  }) async {
    final at = DateTime.now().toUtc().toIso8601String();
    return SessionMessage(
      messageId: 'demo-$clientMessageId',
      clientMessageId: clientMessageId,
      status: 'running',
      createdAt: at,
      updatedAt: at,
    );
  }

  @override
  Stream<AgentSession> watch(String id) async* {
    yield session ??
        AgentSession.fromJson(
          jsonDecode(
            await rootBundle.loadString('contract/fixtures/agent_session.json'),
          ) as Json,
        );
  }
}
