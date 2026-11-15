import 'dart:convert';
import 'dart:io';
import 'package:xuanwu_mobile/contract/app_contract.dart';
import 'package:xuanwu_mobile/data/feed_repository.dart';

class SoulCardFeed extends DemoFeedRepository {
  SoulCardFeed() : super(page: FeedPage.fromJson({
    'contract': 'app.v1', 'status': {'waiting': 1, 'running': 0, 'state_text': '等你确认'},
    'items': [{ 'type': 'card', 'id': 'action:soul-demo', 'at': '2026-11-15T10:00:00.000Z',
      'card': jsonDecode(File('contract/fixtures/soul_card.json').readAsStringSync()) }],
  }));
  final decisions = <Decision>[];
  @override
  Future<void> decide(AppCard card, CardDecisionRequest request) async {
    decisions.add(request.decision);
    await super.decide(card, request);
  }
}
