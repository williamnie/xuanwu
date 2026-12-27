import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:xuanwu_mobile/contract/app_subjects.dart';
import 'package:xuanwu_mobile/data/feed_repository.dart';
import 'package:xuanwu_mobile/data/subject_repository.dart';
import 'package:xuanwu_mobile/data/thread_decision_guard.dart';
import 'package:xuanwu_mobile/design/theme.dart';
import 'package:xuanwu_mobile/design/tokens.g.dart';
import 'package:xuanwu_mobile/features/session/subject_review_sheet.dart';
import 'package:xuanwu_mobile/state/subject_review_state.dart';

const reviewKey = 'session:fixture';
const reviewCommit = '1234567890123456789012345678901234567890';

class ReviewFixture implements SubjectRepository {
  SubjectReview? sent;
  SessionFollowup? followup;
  bool dropResponse = false;
  int posts = 0, reads = 0;

  @override
  Future<SubjectCommits> commits(String key) async => SubjectCommits(
    key,
    'version-1',
    'refs/heads/main',
    const [SubjectCommit(reviewCommit, '导出时间说明', 1798367790000)],
  );

  @override
  Future<SubjectReceipt> submit(SessionRequest review) async {
    posts++;
    if (review is SessionFollowup) {
      followup = review;
      return SubjectReceipt(
        review.requestId,
        review.subjectKey,
        'applied',
        null,
        1,
        todoId: 42,
        actionRef: review.instruction == null ? null : 'A5',
      );
    }
    sent = review as SubjectReview;
    if (dropResponse) throw StateError('fixture lost response');
    return SubjectReceipt(
      review.requestId,
      review.subjectKey,
      'applied',
      'd-example',
      1,
    );
  }

  @override
  Future<SubjectReceipt?> receipt(String requestId) async {
    reads++;
    return sent?.requestId == requestId
        ? SubjectReceipt(requestId, reviewKey, 'applied', 'd-example', 1)
        : null;
  }
}

Future<ReviewFixture> openReviewSheet(
  WidgetTester tester, {
  Brightness brightness = Brightness.light,
  bool dropResponse = false,
}) async {
  tester.view.devicePixelRatio = 1;
  tester.view.physicalSize = const Size(390, 844);
  addTearDown(tester.view.resetPhysicalSize);
  addTearDown(tester.view.resetDevicePixelRatio);
  final repo = ReviewFixture()..dropResponse = dropResponse;
  final actions = SubjectReviewActions(
    repo,
    ThreadDecisionGuard.forReviews(DemoFeedRepository()),
    () => true,
  );
  await tester.pumpWidget(
    ProviderScope(
      overrides: [
        subjectRepositoryProvider.overrideWithValue(repo),
        subjectReviewProvider.overrideWithValue(actions),
      ],
      child: MaterialApp(
        debugShowCheckedModeBanner: false,
        theme: buildXwTheme(brightness),
        home: Scaffold(
          body: Builder(
            builder: (context) => TextButton(
              onPressed: () => showSubjectReview(context, reviewKey),
              child: Text(
                '打开评审',
                style: xwText(XwText.sub, color: context.xw.tx),
              ),
            ),
          ),
        ),
      ),
    ),
  );
  await tester.tap(find.text('打开评审'));
  await tester.pumpAndSettle();
  return repo;
}

void main() {
  testWidgets('接手不需要选评审提交，登记之后要再确认', (tester) async {
    final repo = await openReviewSheet(tester);
    await tester.tap(find.text('接手修改'));
    await tester.pumpAndSettle();
    await tester.enterText(find.byType(TextField).first, '补全导出时间的说明');
    await tester.tap(find.text('登记接手'));
    await tester.pumpAndSettle();
    expect(repo.posts, 1);
    expect(repo.followup?.toJson()['instruction'], '补全导出时间的说明');
    expect(find.textContaining('等待你确认'), findsOneWidget);
  });

  testWidgets('等下一版需选基线和将来的报告时间', (tester) async {
    final repo = await openReviewSheet(tester);
    await tester.tap(find.text('等下一版'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('开始等版'));
    await tester.pumpAndSettle();
    expect(repo.posts, 0);
    await tester.tap(find.text('从哪个提交往后等'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('123456789012  导出时间说明').last);
    await tester.pumpAndSettle();
    await tester.enterText(find.byType(TextField).at(0), 'docs/export.md');
    await tester.enterText(find.byType(TextField).at(1), '2099-03-12 09:30');
    await tester.tap(find.text('开始等版'));
    await tester.pumpAndSettle();
    expect(repo.posts, 1);
    expect(repo.followup?.toJson()['baseSha'], reviewCommit);
    expect(repo.followup?.toJson()['path'], 'docs/export.md');
    expect(find.textContaining('已开始等下一版'), findsOneWidget);
  });

  testWidgets('手机选出全长提交号，丢了回复时查询原编号', (tester) async {
    final repo = await openReviewSheet(tester, dropResponse: true);
    await tester.tap(find.text('选一个提交'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('123456789012  导出时间说明').last);
    await tester.pumpAndSettle();
    await tester.enterText(find.byType(TextField).at(0), '应该说清楚时间是秒');
    await tester.enterText(find.byType(TextField).at(1), 'docs/export.md');
    await tester.tap(find.text('开始评审'));
    await tester.pumpAndSettle();
    expect(repo.sent?.sha, reviewCommit);
    expect(repo.sent?.paths, ['docs/export.md']);
    expect(find.text('查这次请求'), findsOneWidget);
    await tester.tap(find.text('查这次请求'));
    await tester.pumpAndSettle();
    expect(repo.posts, 1);
    expect(repo.reads, 1);
    expect(find.text('已登记评审，结果会出现在动态里。'), findsOneWidget);
  });
}
