import 'dart:convert';
import 'dart:io';

import 'package:xuanwu_mobile/contract/app_contract.dart';

FeedPage agentSessionDigestPage({bool withQuestion = true}) {
  final completed = jsonDecode(
    File('contract/fixtures/agent_session_card.json').readAsStringSync(),
  ) as Json;
  final question = jsonDecode(
    File('contract/fixtures/agent_session_question_card.json')
        .readAsStringSync(),
  ) as Json;
  Json item(Json card) => {
    'type': 'card',
    'id': card['id'],
    'at': card['updated_at'],
    'card': card,
  };
  return FeedPage.fromJson({
    'contract': 'app.v1',
    'status': {'waiting': withQuestion ? 1 : 0, 'running': 0},
    'items': [
      if (withQuestion)
        item({...question, 'updated_at': '2026-11-06T09:06:00Z'}),
      item({
        ...completed,
        'id': 'session-older',
        'subject_ref': {'type': 'agent_session', 'id': 'codex:older'},
        'headline': '修复登录超时并完成相关回归测试',
        'source': 'movo-web · fix/login · laptop',
        'updated_at': '2026-11-06T09:08:00Z',
        // An older hub can still supply its original primary seen decision.
        'primary': {'label': '知道了', 'decision': 'approve'}, 'secondary': [],
      }),
      {
        'type': 'message',
        'id': 'middle',
        'at': '2026-11-06T09:10:00Z',
        'role': 'xuanwu',
        'text': '其余工作我继续盯着。',
      },
      item({
        ...completed,
        'id': 'session-newer',
        'subject_ref': {'type': 'agent_session', 'id': 'claude:newer'},
        'headline': '把首页卡片间距对齐设计令牌',
        'updated_at': '2026-11-06T09:12:00Z',
      }),
      {
        'type': 'message',
        'id': 'after',
        'at': '2026-11-06T09:13:00Z',
        'role': 'xuanwu',
        'text': '有问题的会话仍会单独问你。',
      },
    ],
  });
}
