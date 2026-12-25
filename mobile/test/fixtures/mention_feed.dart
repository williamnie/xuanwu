import 'dart:convert';
import 'dart:io';

import 'package:xuanwu_mobile/contract/app_contract.dart';
import 'package:xuanwu_mobile/data/feed_repository.dart';

Json mentionFixture(String name) => jsonDecode(File('contract/fixtures/$name.json').readAsStringSync()) as Json;

/// 一段空对话，问得到能 @ 谁。
class MentionFeed extends DemoFeedRepository implements AgentListRepository {
  MentionFeed({this.failing = false}) : super(page: const FeedPage(status: AppStatus.empty, items: []));
  bool failing;
  int asked = 0;
  final said = <String>[];
  AppAgentList list = AppAgentList.fromJson(mentionFixture('agent_list'));

  @override
  Future<AppAgentList> agents() async {
    asked++;
    if (failing) throw StateError('断网');
    return list;
  }

  @override
  Future<void> sayWithAttachments(String text, List<AppAttachment> attachments, {AppCard? card}) async => said.add(text);
}
