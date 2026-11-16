import 'package:xuanwu_mobile/contract/app_contract.dart';

const planBody =
    '## 一句话目标\n\n让手机正确显示**「开始」**后的说明。\n\n'
    '## 做什么\n\n- 支持中文粗体\n- 计划正文按 Markdown 显示\n\n'
    '## 验收\n\n- 保留代码和链接\n- 长正文可以展开\n\n'
    '## 后续\n\n最后一段验收内容。';

AppCard planCard({bool delivered = false, String body = planBody}) =>
    AppCard.fromJson({
      'schema': 'app.card.v1',
      'id': 'plan-markdown',
      'kind': delivered ? 'delivered' : 'decide',
      'tone': delivered ? 'done' : 'wait',
      'label': delivered ? '交付' : '要你定 · 计划',
      'subject_ref': {'type': 'action_proposal', 'id': 'plan-markdown'},
      'headline': '手机中文与计划正文显示',
      'risk': 'high',
      'facts': [
        {'label': '项目', 'value': 'xuanwu'},
        {'label': '做什么', 'value': body},
      ],
      'primary': {'label': '开始', 'decision': 'approve'},
      'secondary': [],
      'updated_at': '2026-11-16T10:00:00Z',
    });
