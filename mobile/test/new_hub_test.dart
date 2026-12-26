import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';
import 'package:xuanwu_mobile/app/providers.dart';
import 'package:xuanwu_mobile/contract/app_contract.dart';
import 'package:xuanwu_mobile/data/feed_repository.dart';
import 'package:xuanwu_mobile/data/hub_client.dart';
import 'package:xuanwu_mobile/design/theme.dart';
import 'package:xuanwu_mobile/features/me/me_page.dart';
import 'package:xuanwu_mobile/features/me/me_settings.dart';
import 'package:xuanwu_mobile/features/thread/thread_flow.dart';
import 'package:xuanwu_mobile/features/thread/thread_screen.dart';
import 'package:xuanwu_mobile/features/thread/voice_hold_button.dart';
import 'package:xuanwu_mobile/state/feed_state.dart';
import 'package:xuanwu_mobile/state/matter_state.dart';
import 'package:xuanwu_mobile/state/settings_state.dart';
import 'package:xuanwu_mobile/state/thread_state.dart';
import 'package:xuanwu_mobile/state/todo_state.dart';
import 'package:xuanwu_mobile/state/voice_state.dart';

/// 连上新玄武：它没有的功能（语音、待办、事项、设置）回 404，入口收起；有了就自己出来。
/// 自己电脑上的会话跑完，主对话流里看得到。
const _gone = HubRequestFailed(404, '没有');

class _Voice implements VoiceApi {
  _Voice({this.there = false});
  bool there;
  @override
  Future<VoiceStatus> status() async => there ? const VoiceStatus(asrEnabled: true, ttsEnabled: true) : throw _gone;
  @override
  Future<bool> setAutoSpeak(bool value) async => value;
  @override
  Future<String> transcribe(String filePath, {String? language}) async => '';
  @override
  Future<Uint8List> speak(String text) async => Uint8List(0);
}

class _Player implements VoicePlayerAdapter {
  @override
  Stream<void> get onComplete => const Stream.empty();
  @override
  Future<void> playBytes(Uint8List bytes) async {}
  @override
  Future<void> stop() async {}
  @override
  Future<void> dispose() async {}
}

class _Matters implements MatterApi {
  _Matters({this.there = false});
  final bool there;
  @override
  Future<List<AppMatterSummary>> listMatters({bool includeClosed = true}) async => there ? const [] : throw _gone;
  @override
  dynamic noSuchMethod(Invocation invocation) => throw _gone;
}

class _Todos implements TodoApi {
  @override
  dynamic noSuchMethod(Invocation invocation) => throw _gone;
}

class _Settings implements AppSettingsApi {
  _Settings(this.status);
  final int status;
  @override
  Future<AppSettings> load() async => throw HubRequestFailed(status, '不行');
  @override
  dynamic noSuchMethod(Invocation invocation) => throw _gone;
}

AppCard _card(String name) =>
    AppCard.fromJson(jsonDecode(File('contract/fixtures/$name.json').readAsStringSync()) as Map<String, Object?>);

CardItem _item(AppCard card) => CardItem(id: card.id, at: card.updatedAt, card: card);

FeedPage _page(List<FeedItem> items) => FeedPage(
  items: items,
  status: AppStatus(waiting: items.length, running: 0),
);

Future<List<String>> _home(WidgetTester tester, List<FeedItem> items, {bool old = false}) async {
  final opened = <String>[];
  tester.view
    ..devicePixelRatio = 1
    ..physicalSize = const Size(390, 844);
  addTearDown(tester.view.reset);
  final repo = DemoFeedRepository(page: _page(items));
  await tester.pumpWidget(
    ProviderScope(
      overrides: [
        feedRepositoryProvider.overrideWithValue(repo),
        voiceApiProvider.overrideWithValue(_Voice(there: old)),
        voicePlayerProvider.overrideWithValue(_Player()),
        matterApiProvider.overrideWithValue(_Matters(there: old)),
        todoApiProvider.overrideWithValue(_Todos()),
      ],
      child: MaterialApp.router(
        theme: buildXwTheme(Brightness.dark),
        routerConfig: GoRouter(routes: [
          GoRoute(path: '/', builder: (_, _) => const ThreadScreen()),
          GoRoute(path: '/sessions', builder: (_, _) {
            opened.add('/sessions');
            return const Scaffold(body: Text('会话页'));
          }),
        ]),
      ),
    ),
  );
  await tester.pumpAndSettle();
  return opened;
}

void main() {
  testWidgets('自己电脑上的会话跑完了，主对话流里有一行，点开能看到它最后说的话', (tester) async {
    final done = _item(_card('agent_session_card'));
    final model = ThreadController(DemoFeedRepository(), FeedController(), FeedState(items: [done], loading: false));
    addTearDown(model.dispose);
    final open = ValueNotifier<Set<String>>({});
    addTearDown(open.dispose);
    await tester.pumpWidget(
      ProviderScope(
        child: MaterialApp(
          theme: buildXwTheme(Brightness.dark),
          home: Scaffold(
            body: ValueListenableBuilder(
              valueListenable: open,
              builder: (_, ids, _) => ThreadFlow(
                model: model,
                pane: ThreadPane.stream,
                expanded: ids,
                onToggle: (id) => open.value = {id},
              ),
            ),
          ),
        ),
      ),
    );
    await tester.pumpAndSettle();
    expect(find.text(streamTitle(done.card)), findsOneWidget);
    expect(find.text('看会话'), findsNothing);
    await tester.tap(find.text(streamTitle(done.card)));
    await tester.pumpAndSettle();
    expect(find.text('看会话'), findsOneWidget);
  });

  testWidgets('新玄武没有语音：麦克风入口收起；有语音的就在', (tester) async {
    await _home(tester, []);
    expect(find.byType(VoiceModeToggleButton), findsNothing);
    expect(find.byType(TextField), findsOneWidget);
  });

  testWidgets('有语音的 hub，麦克风入口照旧', (tester) async {
    await _home(tester, [], old: true);
    expect(find.byType(VoiceModeToggleButton), findsOneWidget);
  });

  testWidgets('只有会话在问你时，点「待定」直接到会话页，不进空抽屉', (tester) async {
    final opened = await _home(tester, [_item(_card('agent_session_question_card'))]);
    await tester.tap(find.byKey(const ValueKey('header-pending-pill')));
    await tester.pumpAndSettle();
    expect(opened, isNotEmpty);
    expect(find.text('会话页'), findsOneWidget);
  });

  testWidgets('自己会话里的批准在主页是一张能点的卡，算进「待定」抽屉', (tester) async {
    final card = AppCard.fromJson({
      ..._card('approval_card').toJson()..remove('run_ref'),
      'id': 'approval:session:m1:a1',
      'intent': 'session_approval',
      'subject_ref': {'type': 'agent_session', 'id': 'codex:s1'},
      'choices': [
        {'id': 'once', 'label': '只这一次', 'risk': 'low'},
        {'id': 'all', 'label': '以后都行', 'risk': 'high'},
      ],
      'default_choice': 'once',
      'primary': {'label': '同意', 'decision': 'approve'},
      'secondary': [{'label': '不同意', 'decision': 'reject'}],
    });
    final opened = await _home(tester, [_item(card)]);
    expect(find.byKey(ValueKey('stream-decide-${card.id}')), findsOneWidget);
    expect(find.text('以后都行'), findsOneWidget);
    expect(find.text('不同意'), findsOneWidget);
    expect(find.text('同意'), findsOneWidget);
    expect(find.textContaining('仅本次'), findsNothing, reason: '也能选「以后都行」');
    await tester.tap(find.byKey(const ValueKey('header-pending-pill')));
    await tester.pumpAndSettle();
    expect(opened, isEmpty);
    expect(find.text('事项'), findsOneWidget);
  });

  testWidgets('新玄武没有事项和待办：抽屉里不摆「等别人」和待办按钮', (tester) async {
    await _home(tester, []);
    await tester.tap(find.byKey(const ValueKey('header-quiet-matters')));
    await tester.pumpAndSettle();
    expect(find.text('在推进'), findsOneWidget);
    expect(find.text('等别人'), findsNothing);
    expect(find.byIcon(Icons.checklist_rounded), findsNothing);
  });

  testWidgets('有事项的 hub，抽屉照旧', (tester) async {
    await _home(tester, [], old: true);
    await tester.tap(find.byKey(const ValueKey('header-quiet-matters')));
    await tester.pumpAndSettle();
    expect(find.text('等别人'), findsOneWidget);
    expect(find.byIcon(Icons.checklist_rounded), findsOneWidget);
  });

  testWidgets('新玄武没有这些设置：不报红字；别的错照样说', (tester) async {
    for (final (status, errors) in [(404, 0), (500, 1)]) {
      await tester.pumpWidget(
        ProviderScope(
          key: ValueKey(status),
          retry: (_, _) => null,
          overrides: [appSettingsApiProvider.overrideWithValue(_Settings(status))],
          child: MaterialApp(theme: buildXwTheme(Brightness.dark), home: const Scaffold(body: MeSettingsSection())),
        ),
      );
      await tester.pumpAndSettle();
      expect(find.byKey(const ValueKey('settings-error')), findsNWidgets(errors), reason: '$status');
    }
  });

  testWidgets('「我」里没有语音就不摆语音那张卡', (tester) async {
    for (final there in [false, true]) {
      await tester.pumpWidget(
        ProviderScope(
          key: ValueKey(there),
          overrides: [
            voiceApiProvider.overrideWithValue(_Voice(there: there)),
            voicePlayerProvider.overrideWithValue(_Player()),
            appSettingsApiProvider.overrideWithValue(null),
          ],
          child: MaterialApp(theme: buildXwTheme(Brightness.dark), home: const MePage()),
        ),
      );
      await tester.pumpAndSettle();
      expect(find.byKey(const ValueKey('voice-auto-speak-switch')), there ? findsOneWidget : findsNothing);
    }
  });
}
