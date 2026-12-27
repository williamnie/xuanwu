import 'app_contract.dart';

/// `GET /api/app/agent-sessions/:id`（`app.agent_session.v1`，ADR 2.11）：桌面直接开的会话，只读。
class AgentSessionTurn {
  const AgentSessionTurn({
    required this.seq,
    required this.at,
    this.user,
    this.assistant,
    this.messageId,
  });
  factory AgentSessionTurn.fromJson(Json json) => AgentSessionTurn(
    seq: json['seq'] as int,
    at: json['at'] as String,
    messageId: json['message_id'] as String?,
    user: json['user'] as String?,
    assistant: json['assistant'] as String?,
  );
  final int seq;
  final String at;
  final String? user, assistant, messageId;
  Json toJson() => {
    'seq': seq,
    if (messageId != null) 'message_id': messageId,
    if (user != null) 'user': user,
    if (assistant != null) 'assistant': assistant,
    'at': at,
  };
}

class AgentSession {
  const AgentSession({
    required this.id,
    required this.agent,
    required this.project,
    required this.branch,
    required this.machine,
    required this.title,
    required this.open,
    required this.lastActiveAt,
    required this.resumeCommand,
    required this.turns,
    this.subjectKey,
    this.continuation,
    this.messages,
  });
  factory AgentSession.fromJson(Json json) {
    if (json['contract'] != 'app.agent_session.v1') {
      throw FormatException('unknown session contract: ${json['contract']}');
    }
    return AgentSession(
      id: json['id'] as String,
      subjectKey: json['subject_key'] as String?,
      agent: json['agent'] as String,
      project: json['project'] as String,
      branch: json['branch'] as String,
      machine: json['machine'] as String,
      title: json['title'] as String,
      open: json['open'] as bool,
      lastActiveAt: json['last_active_at'] as String,
      resumeCommand: json['resume_command'] as String,
      continuation: json['continuation'] == null
          ? null
          : SessionContinuation.fromJson(json['continuation'] as Json),
      messages: json['messages'] == null
          ? null
          : [
              for (final message in json['messages'] as List)
                SessionMessage.fromJson(message as Json),
            ],
      turns: [
        for (final turn in json['turns'] as List)
          AgentSessionTurn.fromJson(turn as Json),
      ],
    );
  }
  final String id,
      agent,
      project,
      branch,
      machine,
      title,
      lastActiveAt,
      resumeCommand;
  final bool open;
  final String? subjectKey;
  final List<AgentSessionTurn> turns;
  final SessionContinuation? continuation;
  final List<SessionMessage>? messages;
  Json toJson() => {
    'contract': 'app.agent_session.v1',
    'id': id,
    if (subjectKey != null) 'subject_key': subjectKey,
    'agent': agent,
    'project': project,
    'branch': branch,
    'machine': machine,
    'title': title,
    'open': open,
    'last_active_at': lastActiveAt,
    'resume_command': resumeCommand,
    if (continuation != null) 'continuation': continuation!.toJson(),
    if (messages != null)
      'messages': [for (final message in messages!) message.toJson()],
    'turns': [for (final turn in turns) turn.toJson()],
  };
}

class SessionContinuation {
  const SessionContinuation({
    required this.canReply,
    this.reason,
    this.delivery,
    this.busy,
  });
  factory SessionContinuation.fromJson(Json json) => SessionContinuation(
    canReply: json['can_reply'] as bool,
    reason: json['reason'] as String?,
    delivery: json['delivery'] as String?,
    busy: json['busy'] as bool?,
  );
  final bool canReply;
  final String? reason, delivery;
  final bool? busy;
  Json toJson() => {
    'can_reply': canReply,
    if (reason != null) 'reason': reason,
    if (delivery != null) 'delivery': delivery,
    if (busy != null) 'busy': busy,
  };
}

class SessionMessage {
  const SessionMessage({
    required this.messageId,
    required this.clientMessageId,
    required this.status,
    required this.createdAt,
    required this.updatedAt,
    this.reason,
    this.turnSeq,
    this.text,
  });
  factory SessionMessage.fromJson(Json json) => SessionMessage(
    messageId: json['message_id'] as String,
    clientMessageId: json['client_message_id'] as String,
    status: json['status'] as String,
    createdAt: json['created_at'] as String,
    updatedAt: json['updated_at'] as String,
    reason: json['reason'] as String?,
    turnSeq: json['turn_seq'] as int?,
    text: json['text'] as String?,
  );
  final String messageId, clientMessageId, status, createdAt, updatedAt;
  final String? reason;

  /// 没落成会话轮次的消息原文（如没送进会话），供复制或改了重发。
  final String? text;
  final int? turnSeq;
  Json toJson() => {
    'message_id': messageId,
    'client_message_id': clientMessageId,
    'status': status,
    'created_at': createdAt,
    'updated_at': updatedAt,
    if (reason != null) 'reason': reason,
    if (turnSeq != null) 'turn_seq': turnSeq,
    if (text != null) 'text': text,
  };
}

/// `GET /api/app/agent-sessions` 列表项（`app.agent_session_list.v1`）。
class AgentSessionSummary {
  const AgentSessionSummary({
    required this.id,
    required this.agent,
    required this.project,
    required this.branch,
    required this.machine,
    required this.title,
    required this.open,
    required this.asking,
    required this.lastActiveAt,
    this.summary,
    this.subjectKey,
  });

  factory AgentSessionSummary.fromJson(Json json) => AgentSessionSummary(
    id: json['id'] as String,
    subjectKey: json['subject_key'] as String?,
    agent: json['agent'] as String,
    project: json['project'] as String? ?? '',
    branch: json['branch'] as String? ?? '',
    machine: json['machine'] as String? ?? '',
    title: json['title'] as String? ?? '',
    summary: json['summary'] as String?,
    open: json['open'] as bool? ?? false,
    asking: json['asking'] as bool? ?? false,
    lastActiveAt: json['last_active_at'] as String,
  );

  final String id, agent, project, branch, machine, title, lastActiveAt;
  final String? summary, subjectKey;
  final bool open, asking;

  DateTime get lastActiveAtTime =>
      DateTime.tryParse(lastActiveAt) ?? DateTime.fromMillisecondsSinceEpoch(0);
}

class AgentSessionList {
  const AgentSessionList({required this.sessions});

  factory AgentSessionList.fromJson(Json json) {
    if (json['contract'] != 'app.agent_session_list.v1') {
      throw FormatException('unknown session list contract: ${json['contract']}');
    }
    return AgentSessionList(
      sessions: [
        for (final item in json['sessions'] as List)
          AgentSessionSummary.fromJson(item as Json),
      ],
    );
  }

  final List<AgentSessionSummary> sessions;
}
