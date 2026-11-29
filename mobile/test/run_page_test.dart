import 'package:xuanwu_mobile/contract/run_turn_detail.dart';
import 'dart:convert';
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:go_router/go_router.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:xuanwu_mobile/contract/app_contract.dart';
import 'package:xuanwu_mobile/contract/run_contract.dart';
import 'package:xuanwu_mobile/data/run_repository.dart';
import 'package:xuanwu_mobile/design/theme.dart';
import 'package:xuanwu_mobile/features/run/run_page.dart';
import 'package:xuanwu_mobile/state/run_state.dart';

class RecordingRunRepository implements RunRepository {
  RecordingRunRepository(this.run);
  final RunTimeline run;
  @override
  Future<RunTurnDetail> turnDetail(String id, String session, String turn) async => const RunTurnDetail({'available': false, 'items': []});
  final calls = <(String, Json)>[];
  @override
  Stream<RunTimeline> watch(String id) => Stream.value(run);
  @override
  Future<void> action(String id, String action, Json body) async {
    calls.add((action, body));
  }
}

RunTimeline fixture({bool active = true, bool queued = false}) {
  final json = jsonDecode(
    File('contract/fixtures/run_timeline.json').readAsStringSync(),
  ) as Json;
  json['active'] = active;
  var run = RunTimeline.fromJson(json);
  if (queued) {
    run = run.apply(
      (jsonDecode(
            File('contract/fixtures/run_events.json').readAsStringSync(),
          ) as List).first
          as Json,
    );
  }
  return run;
}

Future<void> pump(WidgetTester tester, RecordingRunRepository repo) async {
  tester.view
    ..physicalSize = const Size(390, 844)
    ..devicePixelRatio = 1;
  addTearDown(tester.view.reset);
  await tester.pumpWidget(
    ProviderScope(
      overrides: [runRepositoryProvider.overrideWithValue(repo)],
      child: MaterialApp(
        theme: buildXwTheme(Brightness.dark),
        home: const RunPage(runId: 'demo'),
      ),
    ),
  );
  await tester.pumpAndSettle();
}

void main() {
  testWidgets(
    'closed run keeps a composer and returns to a separately confirmed plan',
    (tester) async {
      final json = fixture(active: false).toJson()..['closed'] = true;
      final repo = RecordingRunRepository(RunTimeline.fromJson(json));
      final router = GoRouter(
        initialLocation: '/run',
        routes: [
          GoRoute(
            path: '/',
            builder: (_, _) => const Scaffold(body: Text('新的计划')),
          ),
          GoRoute(
            path: '/run',
            builder: (_, _) => const RunPage(runId: 'demo'),
          ),
        ],
      );
      addTearDown(router.dispose);
      await tester.pumpWidget(
        ProviderScope(
          overrides: [runRepositoryProvider.overrideWithValue(repo)],
          child: MaterialApp.router(
            theme: buildXwTheme(Brightness.dark),
            routerConfig: router,
          ),
        ),
      );
      await tester.pumpAndSettle();
      expect(find.text('继续：说下一步'), findsOneWidget);
      expect(find.byTooltip('停下'), findsNothing);
      await tester.enterText(find.byType(TextField), '加一个新功能');
      await tester.tap(find.byTooltip('发送'));
      await tester.pumpAndSettle();
      expect(repo.calls.first.$1, 'continue');
      expect(repo.calls.first.$2, {'text': '加一个新功能'});
      expect(find.text('新的计划'), findsOneWidget);
    },
  );
  testWidgets(
    'active send offers wait or interrupt; command expands; stop uses run action',
    (tester) async {
      final repo = RecordingRunRepository(fixture());
      await pump(tester, repo);
      await tester.tap(find.text('rg "width" lib/features/feed'));
      await tester.pumpAndSettle();
      expect(
        find.textContaining('card_view.dart: constraints:'),
        findsOneWidget,
      );
      await tester.enterText(find.byType(TextField), '先加测试');
      await tester.tap(find.byTooltip('发送'));
      await tester.pumpAndSettle();
      expect(find.text('等这一步做完再发'), findsOneWidget);
      expect(find.text('打断并发送'), findsOneWidget);
      await tester.tap(find.text('等这一步做完再发'));
      await tester.pumpAndSettle();
      expect(repo.calls.last.$1, 'say');
      expect(repo.calls.last.$2, {'text': '先加测试', 'mode': 'after_step'});
      await tester.enterText(find.byType(TextField), '现在改方向');
      await tester.tap(find.byTooltip('发送'));
      await tester.pumpAndSettle();
      await tester.tap(find.text('打断并发送'));
      await tester.pumpAndSettle();
      expect(repo.calls.last.$1, 'say');
      expect(repo.calls.last.$2, {'text': '现在改方向', 'mode': 'interrupt'});
      await tester.tap(find.byTooltip('停下'));
      await tester.pumpAndSettle();
      expect(repo.calls.last.$1, 'interrupt');
    },
  );
  testWidgets('idle send is direct; waiting message can be retracted', (
    tester,
  ) async {
    final repo = RecordingRunRepository(fixture(active: false, queued: true));
    await pump(tester, repo);
    await tester.ensureVisible(find.text('撤回'));
    await tester.tap(find.text('撤回'));
    await tester.pumpAndSettle();
    expect(repo.calls.last.$1, 'messages/e/retract');
    await tester.enterText(find.byType(TextField), '继续');
    await tester.tap(find.byTooltip('发送'));
    await tester.pumpAndSettle();
    expect(find.text('等这一步做完再发'), findsNothing);
    expect(repo.calls.last.$1, 'say');
    expect(repo.calls.last.$2, {'text': '继续', 'mode': 'after_step'});
  });
}
