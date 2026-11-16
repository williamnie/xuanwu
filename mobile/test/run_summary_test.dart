import 'dart:convert';
import 'dart:io';

import 'run_page_test.dart' as page;

import 'package:flutter_test/flutter_test.dart';
import 'package:xuanwu_mobile/contract/app_contract.dart';
import 'package:xuanwu_mobile/contract/run_contract.dart';

void main() {
  testWidgets(
    'Run view displays the four summary sections and hides native process action',
    (tester) async {
      final json = page.fixture(active: false).toJson();
      json['entries'] = [
        {
          'id': 'summary',
          'at': '2026-11-16T00:00:00Z',
          'kind': 'agent',
          'state': 'completed',
          'text': '你说的：修复\n\n最后回复：完成\n\n跑了哪些命令：bun test\n\n改了哪些文件：a.ts +2 −1',
          'turn_summary': {
            'session_id': 's',
            'turn_id': 't',
            'node_id': 'n',
            'available': false,
          },
        },
      ];
      await page.pump(
        tester,
        page.RecordingRunRepository(RunTimeline.fromJson(json)),
      );
      for (final label in ['你说的', '最后回复', '跑了哪些命令', '改了哪些文件']) {
        expect(find.textContaining(label, findRichText: true), findsWidgets);
      }
      expect(find.text('看完整过程'), findsNothing);
    },
  );

  test('summary native reference survives parsing and serialization', () {
    final entry = <String, Object?>{
      'id': 'summary',
      'at': '2026-11-16T00:00:00Z',
      'kind': 'agent',
      'text': '你说的：修复\n最后回复：完成\n跑了哪些命令：bun test\n改了哪些文件：a.ts',
      'state': 'completed',
      'turn_summary': {
        'session_id': 's',
        'turn_id': 't',
        'node_id': 'n',
        'available': false,
      },
    };
    expect(RunEntry.fromJson(entry).toJson(), entry);
  });
  test('state snapshot removes completed process entries without losing live updates', () {
    var run = RunTimeline.fromJson(
      jsonDecode(File('contract/fixtures/run_timeline.json').readAsStringSync())
          as Json,
    );
    run = run.apply({
      'type': 'run.upsert',
      'entry': {
        'id': 'summary',
        'at': '2026-11-16T00:00:00Z',
        'kind': 'agent',
        'text': '本轮摘要',
        'state': 'completed',
      },
    });
    run = run.apply({
      'type': 'run.state',
      'entry_ids': ['summary'],
      'active': true,
      'closed': false,
      'status': 'running',
      'approvals': [],
    });
    expect(run.entries.map((e) => e.id), ['summary']);
    run = run.apply({
      'type': 'run.upsert',
      'entry': {
        'id': 'live',
        'at': '2026-11-16T00:00:01Z',
        'kind': 'agent',
        'text': '继续执行',
        'state': 'running',
      },
    });
    expect(run.entries.map((e) => e.id), ['summary', 'live']);
  });
}
