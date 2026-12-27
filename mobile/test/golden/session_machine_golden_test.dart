@Tags(['golden'])
library;

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:xuanwu_mobile/contract/agent_session_contract.dart';
import 'package:xuanwu_mobile/design/theme.dart';
import 'package:xuanwu_mobile/features/session/agent_sessions_page.dart';
import 'package:xuanwu_mobile/state/agent_session_state.dart';
import 'package:xuanwu_mobile/state/thread_state.dart';

import 'golden_fonts.dart';

void main() {
  final cjk = goldenCjkFont();
  setUpAll(() => loadGoldenFonts(cjk));
  for (final brightness in Brightness.values) {
    final theme = brightness == Brightness.dark ? 'night' : 'day';
    testWidgets('46 sessions on separate machines $theme', (tester) async {
      tester.view.devicePixelRatio = 1;
      tester.view.physicalSize = const Size(360, 740);
      addTearDown(tester.view.resetPhysicalSize);
      addTearDown(tester.view.resetDevicePixelRatio);
      final now = DateTime.utc(2027, 3, 8, 10);
      await tester.pumpWidget(
        ProviderScope(
          overrides: [
            sessionCardClockProvider.overrideWithValue(() => now),
            recentAgentSessionsProvider.overrideWith(
              (_) async => [
                for (final machine in ['书房电脑', '工作笔记本'])
                  AgentSessionSummary(
                    id: 'codex:same',
                    subjectKey: 'session:$machine',
                    agent: 'codex',
                    project: '接口说明',
                    branch: 'main',
                    machine: machine,
                    title: '核对时间单位',
                    summary: '已经核对了字段说明。',
                    open: true,
                    asking: false,
                    lastActiveAt: now.toIso8601String(),
                  ),
              ],
            ),
          ],
          child: MaterialApp(
            debugShowCheckedModeBanner: false,
            theme: buildXwTheme(brightness),
            home: const AgentSessionsPage(),
          ),
        ),
      );
      await tester.pumpAndSettle();
      expect(find.textContaining('书房电脑'), findsOneWidget);
      expect(find.textContaining('工作笔记本'), findsOneWidget);
      await expectLater(
        find.byType(WidgetsApp),
        matchesGoldenFile('goldens/46-session-machines-$theme.png'),
      );
    }, skip: cjk == null);
  }
}
