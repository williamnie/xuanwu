import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:xuanwu_mobile/contract/app_contract.dart';
import 'package:xuanwu_mobile/data/feed_repository.dart';
import 'package:xuanwu_mobile/data/hub_client.dart';
import 'package:xuanwu_mobile/state/mention.dart';

import 'fixtures/countdown_feed.dart';
import 'fixtures/mention_feed.dart';
import 'fixtures/thread_screen_harness.dart';

/// 考题：输入框里打 @，点名派给谁。
final menu = find.byKey(const ValueKey('mention-menu'));
Finder row(String id) => find.byKey(ValueKey('mention-$id'));
String typed(WidgetTester tester) => tester.widget<TextField>(find.byType(TextField)).controller!.text;

void main() {
  test('什么时候弹、弹哪几个、选中以后变成什么，跟网页和桌宠同一份题面', () {
    final options = mentionOptions(AppAgentList.fromJson(mentionFixture('agent_list')));
    final cases = mentionFixture('mention_cases');
    for (final one in (cases['shows']! as List).cast<Json>()) {
      final at = mentionAt(one['text']! as String, one['caret']! as int);
      expect(at == null ? const <String>[] : [for (final a in pickMentions(options, at.word)) a.id], one['ids'], reason: one['text'] as String);
    }
    for (final one in (cases['puts']! as List).cast<Json>()) {
      final next = mentionAt(one['text']! as String, one['caret']! as int)!.put(one['id']! as String);
      expect((next.text, next.selection.baseOffset), (one['after'], one['at']));
    }
  });

  testWidgets('打 @ 出名单，点一个就写进去，接着写完发出去；没点不会自己发', (tester) async {
    final repo = MentionFeed();
    await pumpThread(tester, repo);
    expect(menu, findsNothing);
    await tester.enterText(find.byType(TextField), '@');
    await tester.pumpAndSettle();
    expect(menu, findsOneWidget);
    expect(find.text('Antigravity'), findsOneWidget);
    expect(find.textContaining('要先在终端里开一次 agy 验证账号'), findsNothing); // 只写一行，用不了的变灰
    expect(tester.getSize(row('agy')).height, tester.getSize(row('codex')).height);
    await tester.enterText(find.byType(TextField), '@c');
    await tester.pumpAndSettle();
    expect(row('codex'), findsOneWidget);
    expect(row('hermes'), findsNothing);
    await tester.tap(row('codex'));
    await tester.pumpAndSettle();
    expect(typed(tester), '@codex ');
    expect(menu, findsNothing);
    expect(repo.said, isEmpty);
    expect(tester.widget<TextField>(find.byType(TextField)).focusNode!.hasFocus, isTrue);
    await speakToXuanwu(tester, '@codex 修一下登录');
    expect(repo.said, ['@codex 修一下登录']);
    expect(menu, findsNothing);
  });

  testWidgets('项目也在名单里，排在 AI 后面，写明是项目、在哪；打别名也找得到，写进去的是名字', (tester) async {
    final repo = MentionFeed();
    await pumpThread(tester, repo);
    await tester.enterText(find.byType(TextField), '让@记账');
    await tester.pumpAndSettle();
    expect(row('moka'), findsOneWidget);
    expect(find.descendant(of: row('moka'), matching: find.textContaining('默认 linux')), findsOneWidget);
    expect(find.descendant(of: row('moka'), matching: find.textContaining('项目')), findsOneWidget);
    await tester.tap(row('moka'));
    await tester.pumpAndSettle();
    expect(typed(tester), '让@moka ');
    expect(menu, findsNothing);
    expect(repo.said, isEmpty);
  });

  test('老玄武没有项目这一栏，照样读得出 AI', () {
    final list = AppAgentList.fromJson({'agents': [{'id': 'codex', 'name': 'Codex', 'problem': null}]});
    expect(mentionOptions(list).map((one) => (one.id, one.project)), [('codex', false)]);
  });

  testWidgets('每次重新打 @ 都问一遍，接着打字不再问', (tester) async {
    final repo = MentionFeed();
    await pumpThread(tester, repo);
    expect(repo.asked, 0);
    for (final text in ['@', '@h', '好', '@']) {
      await tester.enterText(find.byType(TextField), text);
      await tester.pumpAndSettle();
    }
    expect(repo.asked, 2);
  });

  testWidgets('老玄武没有这一项、断网、这个数据源不支持，都不弹也不报错', (tester) async {
    for (final repo in [MentionFeed(failing: true), CountdownFeed(empty: true)]) {
      await pumpThread(tester, repo);
      await tester.enterText(find.byType(TextField), '@');
      await tester.pumpAndSettle();
      expect(menu, findsNothing);
      expect(tester.takeException(), isNull);
      await tester.pumpWidget(const SizedBox());
    }
  });

  testWidgets('小屏加键盘也不溢出，名单能滚到底', (tester) async {
    final repo = MentionFeed()..list = AppAgentList([for (var i = 0; i < 12; i++) AppAgent(id: 'a$i', name: 'Agent $i')]);
    await pumpThread(tester, repo, size: const Size(320, 568));
    tester.view.viewInsets = const FakeViewPadding(bottom: 280);
    await tester.enterText(find.byType(TextField), '@');
    await tester.pumpAndSettle();
    expect(tester.takeException(), isNull);
    await tester.scrollUntilVisible(row('a11'), 60, scrollable: find.descendant(of: menu, matching: find.byType(Scrollable)));
    await tester.tap(row('a11'));
    await tester.pumpAndSettle();
    expect(typed(tester), '@a11 ');
  });

  test('问的是 /api/app/agents', () async {
    late http.BaseRequest asked;
    final repo = HubFeedRepository(HubClient(
      HubConnection(baseUrl: Uri.parse('http://127.0.0.1:1'), token: 't'),
      client: MockClient((request) async {
        asked = request;
        return http.Response('{"agents":[{"id":"codex","name":"Codex","problem":null}]}', 200, headers: {'content-type': 'application/json'});
      }),
    ));
    expect((await repo.agents()).agents.single.name, 'Codex');
    expect((asked.method, asked.url.path), ('GET', '/api/app/agents'));
  });
}
