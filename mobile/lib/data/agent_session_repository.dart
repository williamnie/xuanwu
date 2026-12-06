import 'dart:convert';

import 'package:flutter/services.dart';

import '../contract/agent_session_contract.dart';
import '../contract/app_contract.dart';
import 'hub_client.dart';
import '../l10n/l10n.dart';

/// 会话快照与幂等续聊（ADR 2.11）。页面开着时定时重拉，新轮次自动出现。
abstract interface class AgentSessionRepository {
  Future<List<AgentSessionSummary>> listRecent();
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
  Future<List<AgentSessionSummary>> listRecent() async {
    try {
      final data = await client
          .getJson('/api/app/agent-sessions')
          .timeout(const Duration(seconds: 20));
      return AgentSessionList.fromJson(data).sessions;
    } on HubRequestFailed catch (error) {
      // 老版本 hub 没有该接口时静默降级为空，不影响页面使用。
      if (error.status == 404) return const [];
      rethrow;
    }
  }

  @override
  Future<SessionMessage> send(
    String id, {
    required String text,
    required String clientMessageId,
  }) async => SessionMessage.fromJson(
    await client.postJson(
      '/api/app/agent-sessions/${Uri.encodeComponent(id)}/messages',
      {'text': text, 'client_message_id': clientMessageId},
      failureMessage: _sendFailureMessage,
    ),
  );

  @override
  Stream<AgentSession> watch(String id) async* {
    final path = '/api/app/agent-sessions/${Uri.encodeComponent(id)}';
    var waitingForFirstResult = true;
    while (true) {
      try {
        final data = await client
            .getJson(path)
            .timeout(const Duration(seconds: 30));
        yield AgentSession.fromJson(data);
        waitingForFirstResult = false;
      } on HubUnauthorized {
        rethrow;
      } catch (error, stack) {
        if (error is HubRequestFailed && error.status == 404) rethrow;
        // 首次连接失败要告诉用户；已显示会话后，临时断线保留现有对话。
        if (waitingForFirstResult) {
          waitingForFirstResult = false;
          yield* Stream<AgentSession>.error(error, stack);
        }
      }
      await Future<void>.delayed(interval);
    }
  }
}

String _sendFailureMessage(int status, String body) => switch (status) {
  403 => tr('m.data.agent_session_repository.1'),
  404 => tr('m.data.agent_session_repository.2'),
  400 || 409 =>
    hubBusinessMessage(body) ??
        (status == 400 ? tr('m.data.agent_session_repository.3') : tr('m.data.agent_session_repository.4')),
  >= 500 => tr('m.data.agent_session_repository.5', {'status': status}),
  _ => tr('m.data.agent_session_repository.6', {'status': status}),
};

class DemoAgentSessionRepository implements AgentSessionRepository {
  DemoAgentSessionRepository({this.session});
  final AgentSession? session;

  @override
  Future<List<AgentSessionSummary>> listRecent() async {
    final s = session ??
        AgentSession.fromJson(
          jsonDecode(
            await rootBundle.loadString('contract/fixtures/agent_session.json'),
          ) as Json,
        );
    final lastReply = s.turns.where((t) => t.assistant?.isNotEmpty == true).lastOrNull?.assistant;
    return [
      AgentSessionSummary(
        id: s.id,
        agent: s.agent,
        project: s.project,
        branch: s.branch,
        machine: s.machine,
        title: s.title,
        summary: lastReply,
        open: s.open,
        asking: false,
        lastActiveAt: s.lastActiveAt,
      ),
    ];
  }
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
                await rootBundle.loadString(
                  'contract/fixtures/agent_session.json',
                ),
              )
              as Json,
        );
  }
}
