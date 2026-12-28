import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:xuanwu_mobile/app/providers.dart';
import 'package:xuanwu_mobile/contract/app_contract.dart';
import 'package:xuanwu_mobile/data/feed_repository.dart';
import 'package:xuanwu_mobile/design/theme.dart';
import 'package:xuanwu_mobile/features/thread/thread_screen.dart';
import 'package:xuanwu_mobile/state/thread_state.dart';
import 'package:xuanwu_mobile/state/voice_state.dart';

class _SilentVoice extends VoiceController {
  @override
  VoiceState build() => const VoiceState();
}

AppCard card({String? source, bool review = false, bool reply = false}) =>
    AppCard(
      id: 'target',
      kind: CardKind.decide,
      tone: CardTone.wait,
      label: reply ? '要你定 · 回复' : '要你定 · 验收',
      subject: SubjectRef(
        type: review ? SubjectType.work : SubjectType.actionProposal,
        id: '123',
      ),
      headline: '校验图片重试',
      source: source,
      risk: review ? Risk.high : Risk.low,
      body: '核对超时重试',
      primary: CardAction(
        label: reply ? '发送' : '同意',
        decision: Decision.approve,
      ),
      secondary: const [
        CardAction(label: '改一下', decision: Decision.requestChanges),
      ],
      reviewKind: review ? 'acceptance' : null,
      updatedAt: '2026-11-09T14:18:00Z',
    );

class DecisionRecorder extends DemoFeedRepository {
  DecisionRecorder(AppCard card)
    : super(
        clock: () => DateTime(2026, 11, 9, 14, 24),
        page: FeedPage(
          items: [CardItem(id: 'item', at: card.updatedAt, card: card)],
          status: AppStatus(waiting: card.kind == CardKind.decide ? 1 : 0, running: 0),
        ),
      );
  final requests = <CardDecisionRequest>[];
  @override
  Future<void> decide(AppCard card, CardDecisionRequest request) async {
    requests.add(request);
  }
}

Future<DecisionRecorder> openWatchChoice(
  WidgetTester tester,
  Brightness brightness,
) async {
  final target = AppCard.fromJson({
    ...card().toJson(),
    'intent': 'watch_pick',
    'id': 'watch-pick:T3:v',
    'label': '要你定',
    'headline': '等 guide.md 的下一版',
    'body': '找到了这个文件的提交，但归属还不能确定',
    'updated_at': DateTime(2026, 11, 9, 14, 18).toUtc().toIso8601String(),
    'subject_ref': {'type': 'work', 'id': 'T3'},
    'primary': {'label': '看这一版', 'decision': 'approve'},
    'secondary': [],
    'choices': [
      {'id': 'candidate-B', 'label': '候选 B'},
    ],
  });
  final repo = DecisionRecorder(target);
  await tester.pumpWidget(
    ProviderScope(
      overrides: [feedRepositoryProvider.overrideWithValue(repo), voiceControllerProvider.overrideWith(_SilentVoice.new)],
      child: MaterialApp(
        debugShowCheckedModeBanner: false,
        theme: buildXwTheme(brightness),
        home: const ThreadScreen(),
      ),
    ),
  );
  await tester.pumpAndSettle();
  return repo;
}

void main() {
  testWidgets('等版未选提交时显示提示，选中后才可提交', (tester) async {
    final repo = await openWatchChoice(tester, Brightness.light);
    expect(find.text('请先选一个提交'), findsOneWidget);
    expect(repo.requests, isEmpty);
    await tester.tap(find.text('候选 B'));
    await tester.pumpAndSettle();
    expect(find.text('看这一版'), findsOneWidget);
    await tester.pump(const Duration(seconds: 1)); // 卡片初次出现的一秒防误触
    final button = find.widgetWithText(TextButton, '看这一版');
    expect(tester.widget<TextButton>(button).onPressed, isNotNull);
    await tester.tap(button);
    await tester.pump(const Duration(milliseconds: 300));
    await tester.pumpAndSettle();
    expect(repo.requests.single.choiceId, 'candidate-B');
  });
  test('真实回复只拆 source 最末的平台段，保留群名并拦住空去向', () {
    expect(
      card(reply: true, source: '支付 · 夜班 · dingtalk').destination,
      '支付 · 夜班',
    );
    expect(card(reply: true, source: '孟浩 · 钉钉').primaryLabel, '发到 孟浩');
    expect(card(reply: true, source: ' · dingtalk').destination, isNull);
    expect(
      card(reply: true, source: '支付 · 夜班 · dingtalk').displaySource,
      '支付 · 夜班 · 钉钉',
    );
    expect(
      card(reply: true, source: '项目组 · feishu-user').displaySource,
      '项目组 · 飞书',
    );
    expect(card(reply: true).primaryLabel, '去向待核实');
  });
  for (final review in [true, false]) {
    final verb = review ? '退回修改' : '把意见交给玄武';
    testWidgets('$verb 需要明确主按钮，输入箭头只留下意见', (tester) async {
      tester.view
        ..devicePixelRatio = 1
        ..physicalSize = const Size(390, 844);
      addTearDown(tester.view.reset);
      final repo = DecisionRecorder(card(review: review, source: '同步服务'));
      await tester.pumpWidget(
        ProviderScope(
          overrides: [feedRepositoryProvider.overrideWithValue(repo)],
          child: MaterialApp(
            theme: buildXwTheme(Brightness.light),
            home: const ThreadScreen(),
          ),
        ),
      );
      await tester.pumpAndSettle();
      await tester.tap(find.text('提意见'));
      await tester.pumpAndSettle();
      await tester.enterText(find.byType(TextField), '补一个超时用例');
      await tester.pump();
      await tester.tap(find.byTooltip('发送'));
      await tester.pumpAndSettle();
      expect(repo.requests, isEmpty);
      expect(find.textContaining('未提交'), findsOneWidget);
      await tester.pump(const Duration(seconds: 1));
      await tester.tap(find.text(verb));
      await tester.pump();
      expect(repo.requests.single.decision, Decision.requestChanges);
      expect(repo.requests.single.instruction, '补一个超时用例');
      await tester.pump(const Duration(milliseconds: 300));
      await tester.pump(const Duration(milliseconds: 120));
      await tester.pumpAndSettle();
    });
  }
}
