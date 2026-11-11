import 'dart:convert';
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:xuanwu_mobile/contract/app_contract.dart';
import 'package:xuanwu_mobile/data/thread_demo_repository.dart';

import 'fixtures/thread_screen_harness.dart';

/// 会话绑定项目的建议卡（T6.2）：手机上「绑定 / 不用了 / 稍后」，「不用了」不弹分拣原因。
class _BindingRepo extends ThreadDemoRepository {
  _BindingRepo() : super(decisionDelay: Duration.zero);

  final calls = <(String, Decision, String?)>[];
  final card = AppCard.fromJson({
    ...(jsonDecode(File('contract/fixtures/project_binding_card.json').readAsStringSync()) as Map<String, Object?>),
    'updated_at': DateTime.now().toUtc().add(const Duration(days: 1)).toIso8601String(),
  });

  @override
  Future<FeedPage> load() async {
    final page = await super.load();
    return FeedPage(items: [CardItem(id: card.id, at: card.updatedAt, card: card), ...page.items], status: page.status);
  }

  @override
  Future<void> decide(AppCard card, CardDecisionRequest request) async {
    calls.add((card.id, request.decision, request.reason));
  }
}

void main() {
  testWidgets('绑定建议卡：「不用了」一键提交、不问分拣原因', (tester) async {
    final repo = _BindingRepo();
    await pumpThread(tester, repo);
    await tester.pump(const Duration(seconds: 1));
    expect(find.text('把「演示会话」绑定到项目 Demo？'), findsWidgets);
    expect(find.text('绑定'), findsWidgets);
    expect(find.text('记成待办'), findsNothing);
    await tester.tap(find.text('不用了').hitTestable().first);
    await tester.pump();
    expect(repo.calls, [('binding:7', Decision.reject, null)]);
    await tester.pump(const Duration(milliseconds: 300));
    await tester.pump(const Duration(milliseconds: 120));
    await tester.pump(const Duration(seconds: 1));
  });
}
