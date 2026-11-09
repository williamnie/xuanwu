import '../contract/app_contract.dart';
import 'hub_client.dart';

const _revise = CardAction(label: '改一下', decision: Decision.requestChanges);
const _reject = CardAction(label: '拒绝', decision: Decision.reject);
const _snooze = CardAction(label: '稍后', decision: Decision.snooze);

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
    text: '帮我审查图片上传的 MR，重点看超时重试。先别改代码。',
  ),
  MessageItem(
    id: 'last-night-xuanwu',
    at: _at(today, 22, 42, yesterday: true),
    speaker: Speaker.xuanwu,
    text: '记下了。先复现超时重试，审查意见发出前给你看。',
  ),
  MessageItem(id: 'morning', at: _at(today, 8, 45), speaker: Speaker.xuanwu, text: '早，小北。夜里 41 条消息，38 条是通知和闲聊，我没打扰你。'),
  _item(
    AppCard(
      id: 'web',
      kind: CardKind.running,
      tone: CardTone.run,
      label: '在跑',
      subject: const SubjectRef(type: SubjectType.work, id: 'web'),
      headline: '首页图片回归',
      source: 'codex · MOVO Web',
      body: 'codex · 重跑窄屏断点',
      runRef: const RunRef(runId: 'web', agent: 'codex'),
      progress: const Progress(
        stage: '重跑窄屏断点',
        done: 2,
        total: 3,
        steps: [
          ProgressStep(text: '14:02 收到任务：复查首页图片在窄屏的表现', state: ProgressStepState.done),
          ProgressStep(text: '14:11 首图断言通过', state: ProgressStepState.done),
          ProgressStep(text: '14:15 开始重跑窄屏断点', state: ProgressStepState.active),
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
    text: '下午撞了 3 件要你定的事。先看小周，他在值班群等人回；MR 14:30 合并，排第二。',
  ),
  _item(
    AppCard(
      id: 'zhou',
      kind: CardKind.decide,
      tone: CardTone.wait,
      label: '要你定 · 回复',
      subject: const SubjectRef(type: SubjectType.inboxDecision, id: 'zhou'),
      headline: '小周 @你：“这波回调报错，和上午的发布有关吗？”还没人回。',
      source: '小周 · 钉钉 支付值班群',
      body: '能贴一条报错的订单号和报错时间吗？',
      person: const PersonRef(key: 'zhou', name: '小周'),
      facts: const [
        Fact(label: '短标题', value: '小周的支付回调'),
        Fact(label: '去向', value: '支付值班群'),
        Fact(label: '回执', value: '已回复小周'),
      ],
      evidence: const [
        Evidence(label: '我的理由', text: '小周在值班群点名问你，线上回调正在报错，群里还没人接。我手上没有发布时间和回调日志，判断不了有没有关系，所以草稿只向他要能核对的信息，不替你下结论。'),
        Evidence(label: '14:18', text: '小周在支付值班群 @你，问回调报错和上午发布有没有关系。'),
        Evidence(label: '14:19', text: '群里 0 人回复。我能读到的只有这条消息。'),
      ],
      risk: Risk.high,
      primary: const CardAction(label: '发到支付值班群', decision: Decision.approve),
      secondary: const [_revise, _reject, _snooze],
      updatedAt: _at(today, 14, 18),
    ),
  ),
  _item(
    AppCard(
      id: 'mr',
      kind: CardKind.decide,
      tone: CardTone.wait,
      label: '要你定 · 审查',
      subject: const SubjectRef(type: SubjectType.actionProposal, id: 'mr'),
      headline: '作者要在 14:30 合并。两台测试机重试后会多存一张图，意见已拟好。',
      source: 'MOVO Android · MR !219',
      body: '两台测试机复现：超时重试后多存一张图。建议同一次上传复用请求编号，验证只写入一条记录后再合并。',
      facts: const [
        Fact(label: '短标题', value: 'MOVO !219 图片重试'),
        Fact(label: '去向', value: 'MR !219 评论'),
        Fact(label: '截止', value: '14:30 合并'),
        Fact(label: '回执', value: '已评论 MOVO Android !219'),
      ],
      evidence: const [
        Evidence(label: '我的理由', text: '作者 14:16 说 14:30 合并，还剩 10 分钟。昨晚你交代只审查、先别改代码，所以我只拟了评论，发不发由你定。合并后再提，就得另开修复。'),
        Evidence(label: '昨晚', text: '你交代：只审查图片上传的 MR，先别改代码。'),
        Evidence(label: '14:12', text: 'codex 用四台 Android 复测，两台在超时重试后出现两条图片记录。'),
        Evidence(label: '14:16', text: '作者在 MR 里说计划 14:30 合并。'),
      ],
      risk: Risk.high,
      primary: const CardAction(label: '评论到 MR !219', decision: Decision.approve),
      secondary: const [_revise, _reject, _snooze],
      updatedAt: _at(today, 14, 16),
    ),
  ),
  _item(
    AppCard(
      id: 'perm',
      kind: CardKind.decide,
      tone: CardTone.problem,
      label: '要你定 · 授权',
      subject: const SubjectRef(type: SubjectType.run, id: 'sync'),
      headline: 'codex 要读这次重试测试的日志，停在这里等你放行。',
      source: 'codex · 同步服务',
      body: '只读 test-output/retry/，仅限这一次执行。',
      runRef: const RunRef(runId: 'sync', agent: 'codex'),
      facts: const [
        Fact(label: '短标题', value: 'codex 要读测试日志'),
        Fact(label: '范围', value: '只读 test-output/retry/，仅限这一次执行。'),
        Fact(label: '回执', value: '已允许 codex 只读测试日志'),
      ],
      evidence: const [
        Evidence(label: '我的理由', text: '同步重试测试失败，codex 没有日志就继续不了。这件事没有截止时间，所以排在后面；它只是在空等。'),
        Evidence(label: '14:07', text: '同步服务的重试测试失败。'),
        Evidence(label: '14:09', text: 'codex 申请只读 test-output/retry/，已暂停。'),
      ],
      risk: Risk.high,
      primary: const CardAction(label: '仅本次允许', decision: Decision.approve),
      secondary: const [_reject],
      updatedAt: _at(today, 14, 9),
    ),
  ),
];

CardItem threadDemoResumedRun(DateTime now) => _item(
  AppCard(
    id: 'sync',
    kind: CardKind.running,
    tone: CardTone.run,
    label: '在跑',
    subject: const SubjectRef(type: SubjectType.work, id: 'sync'),
    source: 'codex · 同步服务',
    headline: '同步服务重试测试',
    body: 'codex · 拿到日志，继续跑',
    runRef: const RunRef(runId: 'sync', agent: 'codex'),
    progress: const Progress(
      stage: '拿到日志，继续跑',
      steps: [
        ProgressStep(text: '仅本次允许读取测试日志', state: ProgressStepState.done),
        ProgressStep(text: '排查同步重试失败', state: ProgressStepState.active),
      ],
    ),
    risk: Risk.low,
    secondary: const [],
    updatedAt: now.toIso8601String(),
  ),
);

CardItem threadDemoDelivery(DateTime now) => _item(AppCard(
  id: 'retry-report', kind: CardKind.delivered, tone: CardTone.done, label: '已交付',
  subject: const SubjectRef(type: SubjectType.handoff, id: 'demo-retry-report'),
  headline: '图片上传复测记录已整理', body: '四台测试机的复测结果已经整理好，可以在网页查看。',
  risk: Risk.low, secondary: const [], hideDeliveryRevision: 0, updatedAt: now.toIso8601String(),
));

String rewriteDemoDraft(AppCard card, String instruction) {
  const literal = '请将草稿原样改为：\n';
  if (instruction.startsWith(literal)) {
    final text = instruction.substring(literal.length).trim();
    if (text.isNotEmpty) return text;
  }
  final short = RegExp('短|精简|简洁').hasMatch(instruction);
  final polite = RegExp('客气|礼貌|委婉|柔和').hasMatch(instruction);
  if (card.id == 'zhou') {
    if (RegExp('只.*(订单|单号)').hasMatch(instruction)) return '能贴一条报错的订单号吗？';
    if (RegExp('只.*时间').hasMatch(instruction)) return '报错是从几点开始的？';
    if (short) return '报错订单号和时间发我一下？';
    if (polite) return '麻烦贴一条报错的订单号和时间，我对一下。';
  }
  if (card.id == 'mr') {
    if (short) return '两台复现：重试多存一张图。请复用请求编号，确认只写一条后再合并。';
    if (polite) return '辛苦看下：两台测试机复现超时重试后多存一张图。能否让同一次上传复用请求编号，验证只写入一条记录后再合并？';
    if (RegExp('别.*合并|不提合并').hasMatch(instruction)) return '两台测试机复现：超时重试后多存一张图。建议同一次上传复用请求编号，并验证只写入一条记录。';
  }
  throw const HubRequestFailed(422, '这句我改不准');
}
