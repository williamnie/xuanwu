import 'dart:convert';
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:xuanwu_mobile/contract/app_contract.dart';
import 'package:xuanwu_mobile/design/theme.dart';
import 'package:xuanwu_mobile/features/me/me_settings.dart';
import 'package:xuanwu_mobile/state/settings_state.dart';

/// 「我」里的玄武主动找你、以后都允许的命令（ADR-0099 2.7 修订 2026-11-11）。全部为构造数据。
class _FakeApi implements AppSettingsApi {
  _FakeApi() : settings = AppSettings.fromJson(jsonDecode(File('contract/fixtures/app_settings.json').readAsStringSync()) as Json);
  AppSettings settings;
  final patches = <Json>[];
  final revoked = <String>[];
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
}

Future<void> _pump(WidgetTester tester, _FakeApi api, {Brightness brightness = Brightness.light}) async {
  tester.view
    ..devicePixelRatio = 1
    ..physicalSize = const Size(390, 1400);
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
