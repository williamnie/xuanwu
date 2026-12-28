import 'package:flutter/widgets.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:xuanwu_mobile/contract/app_contract.dart';
import 'package:xuanwu_mobile/state/voice_state.dart';

import 'fixtures/thread_screen_harness.dart';
import 'thread_decision_test.dart' show DecisionRecorder, card;

Future<DecisionRecorder> openDelivery(
  WidgetTester tester,
  Brightness brightness, {
  bool single = false,
}) async {
  final update = AppCard.fromJson({
    ...card().toJson(),
    'kind': 'delivered',
    'updated_at': DateTime(2026, 11, 9, 14, 18).toUtc().toIso8601String(),
    'intent': 'delivery_next',
    'tone': 'done',
    'id': 'delivery-next:fixture:v',
    'label': '本地已交付',
    'headline': '修复导出时间',
    'body': '已验收，改动留在这台。',
    'subject_ref': {'type': 'work', 'id': 'J1'},
    'primary': {'label': single ? '核对推送范围' : '核对交付范围', 'decision': 'approve'},
    'secondary': [],
    'choices': [
      {'id': 'push', 'label': '准备推送'},
      if (!single) {'id': 'deploy', 'label': '准备上线已推的版本'},
    ],
  });
  final repo = DecisionRecorder(update);
  await pumpThread(
    tester,
    repo,
    brightness: brightness,
    size: const Size(320, 744),
    overrides: [voiceControllerProvider.overrideWith(SilentVoice.new)],
  );
  await tester.tap(find.text('修复导出时间'));
  await tester.pumpAndSettle();
  return repo;
}

void main() {
  for (final (label, id) in [('准备推送', 'push'), ('准备上线已推的版本', 'deploy')]) {
    testWidgets('本地交付后选择$label 带上对应操作', (tester) async {
      final repo = await openDelivery(tester, Brightness.dark);
      expect(find.text('准备推送'), findsOneWidget);
      expect(find.text('准备上线已推的版本'), findsOneWidget);
      expect(repo.requests, isEmpty);
      await tester.tap(find.text(label));
      await tester.pumpAndSettle();
      expect(repo.requests.single.choiceId, id);
    });
  }
  testWidgets('只有推送时保留原来的主按钮', (tester) async {
    final repo = await openDelivery(tester, Brightness.light, single: true);
    await tester.tap(find.text('核对推送范围'));
    await tester.pumpAndSettle();
    expect(repo.requests.single.choiceId, 'push');
  });
  testWidgets('从清单里的已结卡选择上线也带上操作编号', (tester) async {
    final repo = await openDelivery(tester, Brightness.light);
    await tester.tap(find.byKey(const ValueKey('header-quiet-matters')));
    await tester.pumpAndSettle();
    await tester.tap(find.text('已结 1'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('核对交付范围'));
    await tester.pumpAndSettle();
    expect(repo.requests, isEmpty);
    await tester.tap(find.text('准备上线已推的版本').last);
    await tester.pumpAndSettle();
    await tester.tap(find.text('核对交付范围'));
    await tester.pumpAndSettle();
    expect(repo.requests.single.choiceId, 'deploy');
  });
}
