import 'dart:convert';
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:xuanwu_mobile/contract/app_contract.dart';
import 'package:xuanwu_mobile/design/theme.dart';
import 'package:xuanwu_mobile/features/me/me_settings.dart';
import 'package:xuanwu_mobile/state/settings_state.dart';
import 'package:xuanwu_mobile/state/assistant_name.dart';

/// 「我」里的玄武主动找你、以后都允许的命令（ADR-0099 2.7 修订 2026-11-11）。全部为构造数据。
class _FakeApi implements AppSettingsApi {
  _FakeApi() : settings = AppSettings.fromJson(jsonDecode(File('contract/fixtures/app_settings.json').readAsStringSync()) as Json);
  AppSettings settings;
  final patches = <Json>[];
  final revoked = <String>[];
  final modes = <SessionNotify>[];
  bool fail = false;

  @override
  Future<AppSettings> load() async => settings;

  @override
  Future<AppSettings> updateProactive(Json patch) async {
    patches.add(patch);
    if (fail) throw Exception('hub 拒绝了');
    settings = AppSettings(ProactiveSettings.fromJson({...settings.proactive.toJson(), ...patch}), settings.hostShellAllowed);
    return settings;
  }

  @override
  Future<AppSettings> revokeProgram(String program) async {
    revoked.add(program);
    settings = AppSettings(settings.proactive, settings.hostShellAllowed.where((item) => item.program != program).toList());
    return settings;
  }

  @override
  Future<AppSettings> updateSessionNotify(SessionNotify mode) async {
    modes.add(mode);
    if (fail) throw Exception('hub 拒绝了');
    settings = AppSettings(settings.proactive, settings.hostShellAllowed, sessionNotify: mode);
    return settings;
  }

  @override
  Future<AppSettings> updateAssistantName(String name) async {
    settings = AppSettings(settings.proactive, settings.hostShellAllowed, sessionNotify: settings.sessionNotify, assistantName: name);
    return settings;
  }
}

Future<void> _pump(WidgetTester tester, _FakeApi api, {Brightness brightness = Brightness.light, double width = 390}) async {
  tester.view
    ..devicePixelRatio = 1
    ..physicalSize = Size(width, 1400);
  addTearDown(tester.view.reset);
  await tester.pumpWidget(ProviderScope(
    overrides: [appSettingsApiProvider.overrideWithValue(api)],
    child: MaterialApp(
      theme: buildXwTheme(brightness),
      home: const Scaffold(body: SingleChildScrollView(padding: EdgeInsets.all(16), child: MeSettingsSection())),
    ),
  ));
  await tester.pumpAndSettle();
}

void main() {
  testWidgets('改名：「我」里改完，称呼助理的地方跟着变', (tester) async {
    final api = _FakeApi();
    await _pump(tester, api);
    expect(find.byKey(const ValueKey('assistant-name')), findsOneWidget);
    expect(find.text('玄武主动找你'), findsOneWidget);
    await tester.tap(find.byKey(const ValueKey('assistant-rename')));
    await tester.pumpAndSettle();
    await tester.enterText(find.byType(TextFormField), ' 小北 ');
    await tester.tap(find.text('确定'));
    await tester.pumpAndSettle();
    expect(api.settings.assistantName, '小北');
    expect(find.text('小北主动找你'), findsOneWidget);
    final container = ProviderScope.containerOf(tester.element(find.byType(MeSettingsSection)));
    expect(container.read(assistantNameProvider), '小北');
  });

  testWidgets('会话在问你提醒三档：默认没看到再提醒，切换后保存并更新说明', (tester) async {
    final api = _FakeApi();
    await _pump(tester, api);
    final row = find.byKey(const ValueKey('session-notify'));
    expect(find.text('会话向你提问 2 分钟里你没在电脑回复才推送；普通跑完不推送。'), findsOneWidget);
    await tester.tap(find.descendant(of: row, matching: find.text('立即')));
    await tester.pumpAndSettle();
    expect(api.modes, [SessionNotify.immediate]);
    expect(find.text('会话向你提问时立即推送，普通跑完不推送（可在顶部会话入口查看）。'), findsOneWidget);
    await tester.tap(find.descendant(of: row, matching: find.text('不推送')));
    await tester.pumpAndSettle();
    expect(api.modes.last, SessionNotify.off);
    expect(find.text('不推送；提问仍会出现在信息流里，全部会话可在顶部入口查看。'), findsOneWidget);
    api.fail = true;
    await tester.tap(find.descendant(of: row, matching: find.text('立即')));
    await tester.pumpAndSettle();
    expect(find.byKey(const ValueKey('settings-error')), findsOneWidget);
    expect(find.text('不推送；提问仍会出现在信息流里，全部会话可在顶部入口查看。'), findsOneWidget);
  });

  testWidgets('旧 hub 没有会话提醒设置时不显示这一块', (tester) async {
    final api = _FakeApi();
    final json = api.settings.toJson()..remove('session_notify');
    api.settings = AppSettings.fromJson(json);
    await _pump(tester, api);
    expect(find.byKey(const ValueKey('session-notify')), findsNothing);
    expect(find.byKey(const ValueKey('proactive-enabled')), findsOneWidget);
  });

  testWidgets('不限可读取并在数字和不限之间保存', (tester) async {
    final api = _FakeApi();
    api.settings = AppSettings(ProactiveSettings.fromJson({
      ...api.settings.proactive.toJson(), 'event_daily_limit': 12, 'event_min_gap_minutes': 30,
    }), api.settings.hostShellAllowed);
    await _pump(tester, api);
    for (final (key, field, numeric) in [
      ('proactive-limit', 'event_daily_limit', '4 次'),
      ('proactive-gap', 'event_min_gap_minutes', '15 分'),
    ]) {
      final row = find.byKey(ValueKey(key));
      await tester.tap(find.descendant(of: row, matching: find.text('不限')));
      await tester.pumpAndSettle();
      expect(api.patches.last, {field: null});
      expect(api.settings.proactive.toJson()[field], isNull);
      await tester.tap(find.descendant(of: row, matching: find.text(numeric)));
      await tester.pumpAndSettle();
      expect(api.settings.proactive.toJson()[field], field == 'event_daily_limit' ? 4 : 15);
    }
  });

  for (final brightness in [Brightness.light, Brightness.dark]) {
    testWidgets('小屏显示不限和自定义数字 $brightness', (tester) async {
      final api = _FakeApi();
      api.settings = AppSettings(ProactiveSettings.fromJson({
        ...api.settings.proactive.toJson(), 'event_daily_limit': 100, 'event_min_gap_minutes': 0,
      }), api.settings.hostShellAllowed);
      await _pump(tester, api, brightness: brightness, width: 320);
      expect(find.text('不限'), findsNWidgets(2));
      expect(find.text('100 次'), findsOneWidget);
      expect(find.text('0 分钟'), findsOneWidget);
      expect(tester.takeException(), isNull);
    });
  }

  test('可空主动回合设置合同无损往返', () {
    final json = {..._FakeApi().settings.proactive.toJson(), 'event_daily_limit': null, 'event_min_gap_minutes': null};
    expect(ProactiveSettings.fromJson(json).toJson(), json);
  });

  testWidgets('显示当前设置，点分段即提交对应字段', (tester) async {
    final api = _FakeApi();
    await _pump(tester, api);
    expect(find.text('玄武主动找你'), findsOneWidget);
    expect(find.text('1 小时'), findsWidgets);
    await tester.tap(find.descendant(of: find.byKey(const ValueKey('proactive-wait')), matching: find.text('2 小时')));
    await tester.pumpAndSettle();
    expect(api.patches, [{'wait_minutes': 120}]);
    await tester.tap(find.descendant(of: find.byKey(const ValueKey('proactive-midday')), matching: find.text('不看')));
    await tester.pumpAndSettle();
    expect(api.patches.last, {'midday_enabled': false});
    await tester.tap(find.descendant(of: find.byKey(const ValueKey('proactive-enabled')), matching: find.text('关')));
    await tester.pumpAndSettle();
    expect(api.patches.last, {'enabled': false});
    expect(find.byKey(const ValueKey('proactive-wait')), findsNothing);
  });

  testWidgets('电脑上设的值不在选项里时也显示出来', (tester) async {
    final api = _FakeApi()..settings = AppSettings(
      ProactiveSettings.fromJson({...(_FakeApi().settings.proactive.toJson()), 'wait_minutes': 45}), const []);
    await _pump(tester, api);
    expect(find.descendant(of: find.byKey(const ValueKey('proactive-wait')), matching: find.text('45 分钟')), findsOneWidget);
    expect(find.textContaining('还没有'), findsOneWidget);
  });

  testWidgets('收回以后都允许的程序；提交失败保留原值并说明原因', (tester) async {
    final api = _FakeApi();
    await _pump(tester, api);
    expect(find.byKey(const ValueKey('allowed-chrome-use')), findsOneWidget);
    await tester.tap(find.text('收回'));
    await tester.pumpAndSettle();
    expect(api.revoked, ['chrome-use']);
    expect(find.byKey(const ValueKey('allowed-chrome-use')), findsNothing);
    api.fail = true;
    await tester.tap(find.descendant(of: find.byKey(const ValueKey('proactive-limit')), matching: find.text('4 次')));
    await tester.pumpAndSettle();
    expect(find.byKey(const ValueKey('settings-error')), findsOneWidget);
    expect(find.textContaining('没改成'), findsOneWidget);
  });
}
