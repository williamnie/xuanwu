import 'app_contract.dart';

/// `GET /api/app/agent-sessions/:id`（`app.agent_session.v1`，ADR 2.11）：桌面直接开的会话，只读。
class AgentSessionTurn {
  const AgentSessionTurn({required this.seq, required this.at, this.user, this.assistant});
  factory AgentSessionTurn.fromJson(Json json) => AgentSessionTurn(
        seq: json['seq'] as int,
        at: json['at'] as String,
        user: json['user'] as String?,
        assistant: json['assistant'] as String?,
      );
  final int seq;
  final String at;
  final String? user, assistant;
  Json toJson() => {
        'seq': seq,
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
  });
  factory AgentSession.fromJson(Json json) {
    if (json['contract'] != 'app.agent_session.v1') throw FormatException('unknown session contract: ${json['contract']}');
    return AgentSession(
      id: json['id'] as String,
      agent: json['agent'] as String,
      project: json['project'] as String,
      branch: json['branch'] as String,
      machine: json['machine'] as String,
      title: json['title'] as String,
      open: json['open'] as bool,
      lastActiveAt: json['last_active_at'] as String,
      resumeCommand: json['resume_command'] as String,
      turns: [for (final turn in json['turns'] as List) AgentSessionTurn.fromJson(turn as Json)],
    );
  }
  final String id, agent, project, branch, machine, title, lastActiveAt, resumeCommand;
  final bool open;
  final List<AgentSessionTurn> turns;
  Json toJson() => {
        'contract': 'app.agent_session.v1',
        'id': id,
        'agent': agent,
        'project': project,
        'branch': branch,
        'machine': machine,
        'title': title,
        'open': open,
        'last_active_at': lastActiveAt,
        'resume_command': resumeCommand,
        'turns': [for (final turn in turns) turn.toJson()],
      };
}
