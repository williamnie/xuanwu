import '../contract/app_contract.dart';
import 'hub_client.dart';
import '../l10n/l10n.dart';

final _revise = CardAction(label: tr('m.data.thread_demo_items.1'), decision: Decision.requestChanges);
final _reject = CardAction(label: tr('m.data.thread_demo_items.2'), decision: Decision.reject);
final _snooze = CardAction(label: tr('m.data.thread_demo_items.3'), decision: Decision.snooze);

String _at(DateTime today, int hour, int minute, {bool yesterday = false}) {
  // 当天下午的示例剧情必须在真实操作时间之前。
  final storyDay = today.day - (today.hour * 60 + today.minute < 14 * 60 + 24 ? 1 : 0);
  return DateTime(today.year, today.month, storyDay - (yesterday ? 1 : 0), hour, minute).toIso8601String();
}

CardItem _item(AppCard card) => CardItem(id: 'card-${card.id}', at: card.updatedAt, card: card);

List<FeedItem> threadDemoItems(DateTime today) => [
  MessageItem(
    id: 'last-night-user',
    at: _at(today, 22, 41, yesterday: true),
    speaker: Speaker.user,
    text: tr('m.data.thread_demo_items.4'),
  ),
  MessageItem(
    id: 'last-night-xuanwu',
    at: _at(today, 22, 42, yesterday: true),
    speaker: Speaker.xuanwu,
    text: tr('m.data.thread_demo_items.5'),
  ),
  MessageItem(id: 'morning', at: _at(today, 8, 45), speaker: Speaker.xuanwu, text: tr('m.data.thread_demo_items.6')),
  _item(
    AppCard(
      id: 'web',
      kind: CardKind.running,
      tone: CardTone.run,
      label: tr('m.data.thread_demo_items.7'),
      subject: const SubjectRef(type: SubjectType.work, id: 'web'),
      headline: tr('m.data.thread_demo_items.8'),
      source: 'codex · MOVO Web',
      body: tr('m.data.thread_demo_items.9'),
      runRef: const RunRef(runId: 'web', agent: 'codex'),
      progress: Progress(
        stage: tr('m.data.thread_demo_items.10'),
        done: 2,
        total: 3,
        steps: [
          ProgressStep(text: tr('m.data.thread_demo_items.11'), state: ProgressStepState.done),
          ProgressStep(text: tr('m.data.thread_demo_items.12'), state: ProgressStepState.done),
          ProgressStep(text: tr('m.data.thread_demo_items.13'), state: ProgressStepState.active),
        ],
      ),
      risk: Risk.low,
      secondary: const [],
      updatedAt: _at(today, 14, 15),
    ),
  ),
  MessageItem(
    id: 'afternoon',
    at: _at(today, 14, 18),
    speaker: Speaker.xuanwu,
    text: tr('m.data.thread_demo_items.14'),
  ),
  _item(
    AppCard(
      id: 'zhou',
      kind: CardKind.decide,
      tone: CardTone.wait,
      label: tr('m.data.thread_demo_items.15'),
      intent: 'reply',
      subject: const SubjectRef(type: SubjectType.inboxDecision, id: 'zhou'),
      headline: tr('m.data.thread_demo_items.16'),
      source: tr('m.data.thread_demo_items.17'),
      body: tr('m.data.thread_demo_items.18'),
      person: PersonRef(key: 'zhou', name: tr('m.data.thread_demo_items.19')),
      facts: [
        Fact(key: 'short_title', label: '短标题', value: tr('m.data.thread_demo_items.20')),
        Fact(key: 'destination', label: '去向', value: tr('m.data.thread_demo_items.21')),
        Fact(key: 'receipt', label: '回执', value: tr('m.data.thread_demo_items.22')),
      ],
      evidence: [
        Evidence(label: tr('m.data.thread_demo_items.23'), text: tr('m.data.thread_demo_items.24')),
        Evidence(label: '14:18', text: tr('m.data.thread_demo_items.25')),
        Evidence(label: '14:19', text: tr('m.data.thread_demo_items.26')),
      ],
      risk: Risk.high,
      primary: CardAction(label: tr('m.data.thread_demo_items.27'), decision: Decision.approve),
      secondary: [_revise, _reject, _snooze],
      updatedAt: _at(today, 14, 18),
    ),
  ),
  _item(
    AppCard(
      id: 'mr',
      kind: CardKind.decide,
      tone: CardTone.wait,
      label: tr('m.data.thread_demo_items.28'),
      intent: 'review',
      subject: const SubjectRef(type: SubjectType.actionProposal, id: 'mr'),
      headline: tr('m.data.thread_demo_items.29'),
      source: 'MOVO Android · MR !219',
      body: tr('m.data.thread_demo_items.30'),
      facts: [
        Fact(key: 'short_title', label: '短标题', value: tr('m.data.thread_demo_items.31')),
        Fact(key: 'destination', label: '去向', value: tr('m.data.thread_demo_items.32')),
        Fact(key: 'due', label: '截止', value: tr('m.data.thread_demo_items.33')),
        Fact(key: 'receipt', label: '回执', value: tr('m.data.thread_demo_items.34')),
      ],
      evidence: [
        Evidence(label: tr('m.data.thread_demo_items.23'), text: tr('m.data.thread_demo_items.35')),
        Evidence(label: tr('m.data.thread_demo_items.36'), text: tr('m.data.thread_demo_items.37')),
        Evidence(label: '14:12', text: tr('m.data.thread_demo_items.38')),
        Evidence(label: '14:16', text: tr('m.data.thread_demo_items.39')),
      ],
      risk: Risk.high,
      primary: CardAction(label: tr('m.data.thread_demo_items.40'), decision: Decision.approve),
      secondary: [_revise, _reject, _snooze],
      updatedAt: _at(today, 14, 16),
    ),
  ),
  _item(
    AppCard(
      id: 'perm',
      kind: CardKind.decide,
      tone: CardTone.problem,
      label: tr('m.data.thread_demo_items.41'),
      subject: const SubjectRef(type: SubjectType.run, id: 'sync'),
      headline: tr('m.data.thread_demo_items.42'),
      source: tr('m.data.thread_demo_items.43'),
      body: tr('m.data.thread_demo_items.44'),
      runRef: const RunRef(runId: 'sync', agent: 'codex'),
      facts: [
        Fact(key: 'short_title', label: '短标题', value: tr('m.data.thread_demo_items.45')),
        Fact(key: 'scope', label: '范围', value: tr('m.data.thread_demo_items.44')),
        Fact(key: 'receipt', label: '回执', value: tr('m.data.thread_demo_items.46')),
      ],
      evidence: [
        Evidence(label: tr('m.data.thread_demo_items.23'), text: tr('m.data.thread_demo_items.47')),
        Evidence(label: '14:07', text: tr('m.data.thread_demo_items.48')),
        Evidence(label: '14:09', text: tr('m.data.thread_demo_items.49')),
      ],
      risk: Risk.high,
      primary: CardAction(label: tr('m.data.thread_demo_items.50'), decision: Decision.approve),
      secondary: [_reject],
      updatedAt: _at(today, 14, 9),
    ),
  ),
];

CardItem threadDemoResumedRun(DateTime now) => _item(
  AppCard(
    id: 'sync',
    kind: CardKind.running,
    tone: CardTone.run,
    label: tr('m.data.thread_demo_items.7'),
    subject: const SubjectRef(type: SubjectType.work, id: 'sync'),
    source: tr('m.data.thread_demo_items.43'),
    headline: tr('m.data.thread_demo_items.51'),
    body: tr('m.data.thread_demo_items.52'),
    runRef: const RunRef(runId: 'sync', agent: 'codex'),
    progress: Progress(
      stage: tr('m.data.thread_demo_items.53'),
      steps: [
        ProgressStep(text: tr('m.data.thread_demo_items.54'), state: ProgressStepState.done),
        ProgressStep(text: tr('m.data.thread_demo_items.55'), state: ProgressStepState.active),
      ],
    ),
    risk: Risk.low,
    secondary: const [],
    updatedAt: now.toIso8601String(),
  ),
);

CardItem threadDemoDelivery(DateTime now) => _item(AppCard(
  id: 'retry-report', kind: CardKind.delivered, tone: CardTone.done, label: tr('m.data.thread_demo_items.56'),
  subject: const SubjectRef(type: SubjectType.handoff, id: 'demo-retry-report'),
  headline: tr('m.data.thread_demo_items.57'), body: tr('m.data.thread_demo_items.58'),
  risk: Risk.low, secondary: const [], hideDeliveryRevision: 0, updatedAt: now.toIso8601String(),
));

String rewriteDemoDraft(AppCard card, String instruction) {
  final literal = tr('m.data.thread_demo_items.59');
  if (instruction.startsWith(literal)) {
    final text = instruction.substring(literal.length).trim();
    if (text.isNotEmpty) return text;
  }
  final short = RegExp('短|精简|简洁').hasMatch(instruction);
  final polite = RegExp('客气|礼貌|委婉|柔和').hasMatch(instruction);
  if (card.id == 'zhou') {
    if (RegExp('只.*(订单|单号)').hasMatch(instruction)) return tr('m.data.thread_demo_items.60');
    if (RegExp('只.*时间').hasMatch(instruction)) return tr('m.data.thread_demo_items.61');
    if (short) return tr('m.data.thread_demo_items.62');
    if (polite) return tr('m.data.thread_demo_items.63');
  }
  if (card.id == 'mr') {
    if (short) return tr('m.data.thread_demo_items.64');
    if (polite) return tr('m.data.thread_demo_items.65');
    if (RegExp('别.*合并|不提合并').hasMatch(instruction)) return tr('m.data.thread_demo_items.66');
  }
  throw HubRequestFailed(422, tr('m.data.thread_demo_items.67'));
}
