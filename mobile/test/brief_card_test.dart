import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:xuanwu_mobile/app/providers.dart';
import 'package:xuanwu_mobile/contract/app_contract.dart';
import 'package:xuanwu_mobile/data/feed_repository.dart';
import 'package:xuanwu_mobile/design/markdown.dart';
import 'package:xuanwu_mobile/design/theme.dart';
import 'package:xuanwu_mobile/features/feed/brief_card.dart';
import 'package:xuanwu_mobile/features/feed/conversation_screen.dart';

FeedPage _fixture() => FeedPage.fromJson(
  jsonDecode(File('contract/fixtures/brief_page.json').readAsStringSync())
      as Json,
);

class _Repo extends DemoFeedRepository {
  _Repo(FeedPage page) : super(page: page);
  final stream = StreamController<StreamEvent>.broadcast();
  final reads = <int>[];
  Completer<void>? pending;
  bool fail = false;
  @override
  Stream<StreamEvent> events() => stream.stream;
  @override
  Future<void> markBriefRead(int id) async {
    reads.add(id);
    await pending?.future;
    if (fail) throw StateError('read failed');
  }
}

Future<void> _pump(
  WidgetTester tester, {
  _Repo? repo,
  Brightness brightness = Brightness.dark,
  Size size = const Size(390, 844),
  double scale = 1,
}) async {
  tester.view
    ..physicalSize = size
    ..devicePixelRatio = 1;
  addTearDown(tester.view.reset);
  final source = repo ?? _Repo(_fixture());
  addTearDown(source.stream.close);
  await tester.pumpWidget(
    ProviderScope(
      overrides: [feedRepositoryProvider.overrideWithValue(source)],
      child: MaterialApp(
        theme: buildXwTheme(brightness),
        builder: (context, child) => MediaQuery(
          data: MediaQuery.of(context)
              .copyWith(textScaler: TextScaler.linear(scale)),
          child: child!,
        ),
        home: const ConversationScreen(),
      ),
    ),
  );
  await tester.pumpAndSettle();
}

void main() {
  testWidgets(
    'unread brief has a four-line Markdown preview and expands / collapses without losing content',
    (tester) async {
      await _pump(tester);
      expect(find.byType(BriefCard), findsOneWidget);
      expect(find.textContaining('早报 · '), findsOneWidget);
      expect(find.text('已读'), findsOneWidget);
      final markdown = tester.widget<XwMarkdown>(find.byType(XwMarkdown));
      expect(markdown.data, (_fixture().items.single as BriefItem).body);
      expect(markdown.collapsible, isFalse);
      final preview = find.byKey(const ValueKey('brief-preview'));
      expect(tester.getSize(preview).height, closeTo(16 * 1.55 * 4, 0.1));
      final collapsedHeight = tester.getSize(find.byType(BriefCard)).height;
      await tester.tap(find.text('展开全文'));
      await tester.pumpAndSettle();
      expect(preview, findsNothing);
      expect(find.text('收起'), findsOneWidget);
      expect(
        tester.getSize(find.byType(BriefCard)).height,
        greaterThan(collapsedHeight),
      );
      await tester.ensureVisible(find.text('收起'));
      await tester.tap(find.text('收起'));
      await tester.pumpAndSettle();
      expect(preview, findsOneWidget);
    },
  );

  testWidgets('read submits once and removes the card after success', (
    tester,
  ) async {
    final repo = _Repo(_fixture())..pending = Completer<void>();
    await _pump(tester, repo: repo);
    await tester.tap(find.text('已读'));
    await tester.pump();
    expect(repo.reads, [42]);
    expect(
      tester
          .widget<TextButton>(find.widgetWithText(TextButton, '处理中…'))
          .onPressed,
      isNull,
    );
    expect(find.byType(BriefCard), findsOneWidget);
    repo.pending!.complete();
    await tester.pumpAndSettle();
    expect(find.byType(BriefCard), findsNothing);
    expect(find.text('还没有内容'), findsOneWidget);
  });

  testWidgets(
    'read failure keeps the brief and allows retry with the normal error message',
    (tester) async {
      final repo = _Repo(_fixture())..fail = true;
      await _pump(tester, repo: repo);
      await tester.tap(find.text('已读'));
      await tester.pumpAndSettle();
      expect(find.byType(BriefCard), findsOneWidget);
      expect(find.byKey(const ValueKey('feed-error')), findsOneWidget);
      repo.fail = false;
      await tester.tap(find.text('已读'));
      await tester.pumpAndSettle();
      expect(repo.reads, [42, 42]);
      expect(find.byType(BriefCard), findsNothing);
      await tester.pump(const Duration(seconds: 6));
    },
  );

  testWidgets(
    'only latest is shown and reading it never exposes older unread history',
    (tester) async {
      final latest = _fixture().items.single as BriefItem;
      final older = BriefItem.fromJson({
        ...latest.toJson(),
        'id': 'brief:41',
        'brief_id': 41,
        'at': '2026-11-08T08:30:00Z',
        'body': '旧简报不能再出现',
      });
      await _pump(
        tester,
        repo: _Repo(FeedPage(items: [latest, older], status: AppStatus.empty)),
      );
      expect(find.byType(BriefCard), findsOneWidget);
      expect(
        tester.widget<BriefCard>(find.byType(BriefCard)).brief.id,
        latest.id,
      );
      await tester.tap(find.text('已读'));
      await tester.pumpAndSettle();
      expect(find.byType(BriefCard), findsNothing);
      expect(find.textContaining('旧简报'), findsNothing);
    },
  );

  testWidgets(
    'new brief resets disclosure and survives an older read response; waiting hides briefs',
    (tester) async {
      final repo = _Repo(_fixture())..pending = Completer<void>();
      await _pump(tester, repo: repo);
      await tester.tap(find.text('展开全文'));
      await tester.pumpAndSettle();
      await tester.ensureVisible(find.text('已读'));
      await tester.tap(find.text('已读'));
      await tester.pump();
      final next = BriefItem.fromJson({
        ...(_fixture().items.single as BriefItem).toJson(),
        'id': 'brief:43',
        'brief_id': 43,
        'kind': 'evening',
        'at': '2026-11-09T18:30:00Z',
      });
      repo.stream.add(FeedUpsert(next));
      await tester.pumpAndSettle();
      expect(find.textContaining('晚报 · '), findsOneWidget);
      expect(find.byKey(const ValueKey('brief-preview')), findsOneWidget);
      repo.pending!.complete();
      await tester.pumpAndSettle();
      expect(
        tester.widget<BriefCard>(find.byType(BriefCard)).brief.id,
        next.id,
      );
      await tester.tap(find.text('等你 0'));
      await tester.pumpAndSettle();
      expect(find.byType(BriefCard), findsNothing);
      await tester.tap(find.text('全部'));
      await tester.pumpAndSettle();
      repo.stream.add(FeedRemove(next.id));
      await tester.pumpAndSettle();
      expect(find.byType(BriefCard), findsNothing);
    },
  );

  for (final brightness in Brightness.values) {
    testWidgets(
      'brief controls fit narrow screens with large text in ${brightness.name}',
      (tester) async {
        await _pump(
          tester,
          brightness: brightness,
          size: const Size(320, 740),
          scale: 1.5,
        );
        expect(tester.takeException(), isNull);
        await tester.tap(find.text('展开全文'));
        await tester.pumpAndSettle();
        expect(tester.takeException(), isNull);
      },
    );
  }
}
