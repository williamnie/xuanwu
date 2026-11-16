import 'dart:convert';
import 'dart:io';

import 'package:xuanwu_mobile/contract/run_turn_detail.dart';
import 'package:xuanwu_mobile/features/run/run_turn_detail.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:xuanwu_mobile/contract/run_contract.dart';
import 'package:xuanwu_mobile/data/run_repository.dart';
import 'package:xuanwu_mobile/design/theme.dart';
import 'package:xuanwu_mobile/features/run/run_page.dart';
import 'package:xuanwu_mobile/state/run_state.dart';

class NativeFixtureRepository extends DemoRunRepository {
  int reads = 0;
  @override
  Future<RunTurnDetail> turnDetail(
    String id,
    String session,
    String turn,
  ) async {
    reads++;
    return RunTurnDetail.fromJson(
      Map<String, Object?>.from(
        jsonDecode(
          File('contract/fixtures/run_turn_detail.json').readAsStringSync(),
        ) as Map,
      ),
    );
  }
}

void main() {
  for (final brightness in [Brightness.light, Brightness.dark]) {
    testWidgets('native output stays complete at small width ($brightness)', (
      tester,
    ) async {
      tester.view
        ..physicalSize = const Size(320, 844)
        ..devicePixelRatio = 1;
      addTearDown(tester.view.reset);
      final repo = NativeFixtureRepository();
      await tester.pumpWidget(
        ProviderScope(
          overrides: [runRepositoryProvider.overrideWithValue(repo)],
          child: MaterialApp(
            theme: buildXwTheme(brightness),
            home: const Scaffold(
              body: SingleChildScrollView(
                child: RunTurnDetailView(
                  runId: 'r',
                  reference: {'session_id': 's', 'turn_id': 't'},
                ),
              ),
            ),
          ),
        ),
      );
      expect(repo.reads, 0);
      await tester.tap(find.text('看完整过程'));
      await tester.pumpAndSettle();
      expect(repo.reads, 1);
      expect(find.text('完整回复'), findsOneWidget);
      await tester.tap(find.textContaining('bun test'));
      await tester.pumpAndSettle();
      expect(find.text('完整输出'), findsOneWidget);
      await tester.tap(find.text('文件变更'));
      await tester.pumpAndSettle();
      expect(find.textContaining('+新增'), findsOneWidget);
      expect(tester.takeException(), isNull);
    });
  }

  testWidgets(
    'summary opens native process lazily and preserves offline reason',
    (tester) async {
      final run = RunTimeline.fromJson({
        'contract': 'app.run_timeline.v1',
        'run_id': 'r',
        'title': 'test',
        'provider': 'codex',
        'status': 'succeeded',
        'active': false,
        'closed': true,
        'approvals': [],
        'entries': [
          {
            'id': 'turn',
            'at': '2026-11-16T00:00:00Z',
            'kind': 'agent',
            'text': '本轮摘要',
            'state': 'completed',
            'turn_summary': {
              'session_id': 's',
              'turn_id': 't',
              'node_id': 'node',
              'available': true,
            },
          },
        ],
      });
      await tester.pumpWidget(
        ProviderScope(
          overrides: [
            runRepositoryProvider.overrideWithValue(
              DemoRunRepository(timeline: run),
            ),
          ],
          child: MaterialApp(
            theme: buildXwTheme(Brightness.dark),
            home: const RunPage(runId: 'r'),
          ),
        ),
      );
      await tester.pumpAndSettle();
      expect(find.text('看完整过程'), findsOneWidget);
      await tester.tap(find.text('看完整过程'));
      await tester.pumpAndSettle();
      expect(find.textContaining('完整过程'), findsWidgets);
      expect(find.text('本轮摘要'), findsOneWidget);
      expect(find.text('重试读取'), findsOneWidget);
    },
  );
}
