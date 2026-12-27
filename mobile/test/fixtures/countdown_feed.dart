import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:xuanwu_mobile/contract/app_contract.dart';
import 'package:xuanwu_mobile/data/feed_repository.dart';

/// 与后端共用的样例；没给截止时间就是还没开始数。
Json countdownCard({String? expiresAt}) => {
  ...(jsonDecode(File('contract/fixtures/countdown_card.json').readAsStringSync()) as Json)..remove('expires_at'),
  'expires_at': ?expiresAt,
};

/// 新玄武的一段对话，外加一个等着数的动作。
class CountdownFeed extends DemoFeedRepository implements CountdownRepository {
  CountdownFeed({this.empty = false}) : super(clock: () => DateTime.utc(2026, 12, 24, 10));
  bool empty;
  int failShown = 0;
  Duration ahead = Duration.zero;
  final shown = <String>[];
  final decisions = <(String, Decision, String?)>[];
  final _events = StreamController<StreamEvent>.broadcast();

  static CardItem item([String? expiresAt]) => CardItem(id: 'A1', at: '2026-12-24T10:00:00.000Z', card: AppCard.fromJson(countdownCard(expiresAt: expiresAt)));

  @override
  Future<FeedPage> load() async => FeedPage(status: AppStatus.empty, items: [
    const MessageItem(id: 'c1:0', at: '2026-12-24T09:59:50.000Z', speaker: Speaker.user, text: '跟小雨说我晚到十分钟'),
    const MessageItem(id: 'c1:1', at: '2026-12-24T09:59:58.000Z', speaker: Speaker.xuanwu, text: '好，十秒后发，要改就说。'),
    if (!empty) item(),
  ]);
  @override
  Stream<StreamEvent> events() => _events.stream;
  void add() { empty = false; _events.add(FeedUpsert(item())); }
  void release() {
    final json = {...countdownCard(), 'updated_at': '2026-12-24T10:00:05.000Z'};
    _events.add(FeedUpsert(CardItem(id: 'A1', at: json['updated_at'] as String, card: AppCard.fromJson(json))));
  }
  void remove() => _events.add(const FeedRemove('A1'));
  void start(Duration left) => _events.add(FeedUpsert(item(DateTime.now().add(left).toUtc().toIso8601String())));

  @override
  Future<Duration> reportShown(AppCard card) async {
    shown.add(card.id);
    if (failShown-- > 0) throw StateError('断网');
    return ahead;
  }

  @override
  Future<void> decide(AppCard card, CardDecisionRequest request) async => decisions.add((card.id, request.decision, request.reason));
}

/// 英文握手后，顶栏有待确认计数，同时显示一张倒计时卡。
class EnglishCountdownFeed extends CountdownFeed {
  @override
  Future<FeedPage> load() async {
    CardItem item(String id, bool counting) {
      final card = AppCard.fromJson({
        ...countdownCard(),
        'updated_at': DateTime(2026, 12, 24, 10).toUtc().toIso8601String(),
        'id': id,
        'intent': counting ? 'countdown' : 'confirm',
        'label': counting ? 'Starting soon' : 'Waiting for approval',
        'headline': 'Deploy Demo ${counting ? "2.0" : "1.0"} to production',
        'subject_ref': {'type': 'action_proposal', 'id': id},
        'progress': {'stage': 'Getting ready'},
        if (!counting) 'primary': {'label': 'Approve', 'decision': 'approve'},
        'secondary': [{'label': counting ? 'Cancel' : 'Decline', 'decision': 'reject'}],
      });
      return CardItem(id: id, at: card.updatedAt, card: card);
    }

    return FeedPage(
      status: AppStatus.fromJson({'waiting': 2, 'running': 0, 'language': 'en-US'}),
      items: [item('A1', false), item('A2', true)],
    );
  }
}
