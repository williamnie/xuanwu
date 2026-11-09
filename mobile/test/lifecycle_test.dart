import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:flutter/widgets.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:xuanwu_mobile/app/app.dart';
import 'package:xuanwu_mobile/app/providers.dart';
import 'package:xuanwu_mobile/contract/agent_session_contract.dart';
import 'package:xuanwu_mobile/contract/app_contract.dart';
import 'package:xuanwu_mobile/contract/run_contract.dart';
import 'package:xuanwu_mobile/data/agent_session_repository.dart';
import 'package:xuanwu_mobile/data/feed_repository.dart';
import 'package:xuanwu_mobile/data/hub_client.dart';
import 'package:xuanwu_mobile/data/run_repository.dart';
import 'package:xuanwu_mobile/state/agent_session_state.dart';
import 'package:xuanwu_mobile/state/feed_state.dart';
import 'package:xuanwu_mobile/state/run_state.dart';

Json fixture(String name) =>
    jsonDecode(File('contract/fixtures/$name.json').readAsStringSync()) as Json;

class _Feed extends DemoFeedRepository {
  final page = FeedPage.fromJson(fixture('feed_page'));
  final refresh = Completer<FeedPage>();
  final updates = StreamController<StreamEvent>.broadcast();
  int loads = 0;
  @override
  Future<FeedPage> load() async => ++loads == 1 ? page : refresh.future;
  @override
  Stream<StreamEvent> events() => updates.stream;
}

class _Run extends DemoRunRepository {
  final streams = <StreamController<RunTimeline>>[];
  @override
  Stream<RunTimeline> watch(String id) {
    final next = StreamController<RunTimeline>();
    streams.add(next);
    return next.stream;
  }
}

class _Session extends DemoAgentSessionRepository {
  final streams = <StreamController<AgentSession>>[];
  @override
  Stream<AgentSession> watch(String id) {
    final next = StreamController<AgentSession>();
    streams.add(next);
    return next.stream;
  }
}

void main() {
  testWidgets(
    'notification shade preserves foreground, feed items and connection',
    (tester) async {
      tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
      final repo = _Feed();
      final container = ProviderContainer(
        overrides: [
          feedRepositoryProvider.overrideWithValue(repo),
          initialConnectionProvider.overrideWithValue(
            HubConnection(
              baseUrl: Uri.parse('http://hub.local'),
              token: 'test',
            ),
          ),
        ],
      );
      addTearDown(container.dispose);
      addTearDown(repo.updates.close);
      await tester.pumpWidget(
        UncontrolledProviderScope(
          container: container,
          child: const XuanwuApp(),
        ),
      );
      await tester.pumpAndSettle();
      final before = container.read(feedControllerProvider);
      expect(before.loading, isFalse);
      expect(repo.loads, 1);

      tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.inactive);
      await tester.pump();
      expect(container.read(appForegroundProvider), isTrue);
      tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
      await tester.pump();
      expect(container.read(feedControllerProvider), same(before));
      expect(repo.loads, 1);
      expect(repo.updates.hasListener, isTrue);
      // UncontrolledProviderScope 的生命周期由本测试持有。
      await tester.pumpWidget(const SizedBox.shrink());
      await tester.pump(const Duration(seconds: 1));
    },
  );

  testWidgets(
    'background cancels feed transport; resume keeps items without loading while refreshing',
    (tester) async {
      final repo = _Feed();
      final container = ProviderContainer(
        overrides: [feedRepositoryProvider.overrideWithValue(repo)],
      );
      addTearDown(container.dispose);
      addTearDown(repo.updates.close);
      final states = <FeedState>[];
      container.listen(
        feedControllerProvider,
        (_, state) => states.add(state),
        fireImmediately: true,
      );
      await tester.pump();
      final before = container.read(feedControllerProvider);
      final foreground = container.read(appForegroundProvider.notifier);
      foreground.lifecycle(AppLifecycleState.paused);
      await tester.pump();
      expect(repo.updates.hasListener, isFalse);
      foreground.lifecycle(AppLifecycleState.resumed);
      await tester.pump();
      expect(repo.loads, 2);
      expect(container.read(feedControllerProvider).items, same(before.items));
      expect(container.read(feedControllerProvider).loading, isFalse);
      expect(states.skip(1).every((state) => !state.loading), isTrue);
      repo.refresh.complete(FeedPage(items: const [], status: AppStatus.empty));
      await tester.pump();
      expect(container.read(feedControllerProvider).items, isEmpty);
      expect(repo.updates.hasListener, isTrue);
    },
  );

  testWidgets(
    'run and desktop session keep snapshots during pause and reconnect in place',
    (tester) async {
      final run = _Run();
      final session = _Session();
      final container = ProviderContainer(
        overrides: [
          runRepositoryProvider.overrideWithValue(run),
          agentSessionRepositoryProvider.overrideWithValue(session),
        ],
      );
      addTearDown(container.dispose);
      final runStates = <AsyncValue<RunTimeline>>[];
      final sessionStates = <AsyncValue<AgentSession>>[];
      container.listen(
        runTimelineProvider('run'),
        (_, next) => runStates.add(next),
        fireImmediately: true,
      );
      container.listen(
        agentSessionProvider('session'),
        (_, next) => sessionStates.add(next),
        fireImmediately: true,
      );
      run.streams.single.add(RunTimeline.fromJson(fixture('run_timeline')));
      session.streams.single.add(
        AgentSession.fromJson(fixture('agent_session')),
      );
      await tester.pump();
      final oldRun = container.read(runTimelineProvider('run'));
      final oldSession = container.read(agentSessionProvider('session'));
      final foreground = container.read(appForegroundProvider.notifier);
      foreground.lifecycle(AppLifecycleState.inactive);
      foreground.lifecycle(AppLifecycleState.resumed);
      await tester.pump();
      expect(run.streams, hasLength(1));
      expect(session.streams, hasLength(1));
      foreground.lifecycle(AppLifecycleState.paused);
      await tester.pump();
      expect(run.streams.first.hasListener, isFalse);
      expect(session.streams.first.hasListener, isFalse);
      foreground.lifecycle(AppLifecycleState.resumed);
      await tester.pump();
      expect(run.streams, hasLength(2));
      expect(session.streams, hasLength(2));
      expect(container.read(runTimelineProvider('run')), same(oldRun));
      expect(container.read(agentSessionProvider('session')), same(oldSession));
      run.streams.last.add(
        RunTimeline.fromJson({...fixture('run_timeline'), 'title': '已更新'}),
      );
      session.streams.last.add(
        AgentSession.fromJson({...fixture('agent_session'), 'title': '已更新'}),
      );
      await tester.pump();
      expect(
        container.read(runTimelineProvider('run')).asData?.value.title,
        '已更新',
      );
      expect(
        container.read(agentSessionProvider('session')).asData?.value.title,
        '已更新',
      );
      expect(runStates.skip(1).every((state) => !state.isLoading), isTrue);
      expect(sessionStates.skip(1).every((state) => !state.isLoading), isTrue);
      for (final stream in [...run.streams, ...session.streams]) {
        unawaited(stream.close());
      }
      await tester.pump(const Duration(milliseconds: 1));
    },
  );

  test('repository identity survives presence changes', () {
    final container = ProviderContainer(
      overrides: [
        initialConnectionProvider.overrideWithValue(
          HubConnection(baseUrl: Uri.parse('http://hub.local'), token: 'test'),
        ),
      ],
    );
    addTearDown(container.dispose);
    container.listen(runRepositoryProvider, (_, _) {});
    final feed = container.read(feedRepositoryProvider);
    final run = container.read(runRepositoryProvider);
    final foreground = container.read(appForegroundProvider.notifier);
    foreground.lifecycle(AppLifecycleState.hidden);
    expect(container.read(appForegroundProvider), isFalse);
    foreground.lifecycle(AppLifecycleState.inactive);
    expect(container.read(appForegroundProvider), isFalse);
    foreground.lifecycle(AppLifecycleState.resumed);
    expect(container.read(feedRepositoryProvider), same(feed));
    expect(container.read(runRepositoryProvider), same(run));
  });
}
