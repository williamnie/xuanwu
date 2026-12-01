import '../contract/run_turn_detail.dart';

import 'dart:convert';

import 'package:flutter/services.dart';

import '../contract/app_contract.dart';
import '../contract/run_contract.dart';
import 'hub_client.dart';
import '../l10n/l10n.dart';

abstract interface class RunRepository {
  Stream<RunTimeline> watch(String id);
  Future<RunTurnDetail> turnDetail(String id, String session, String turn);
  Future<void> action(String id, String action, Json body);
}

class HubRunRepository implements RunRepository {
  HubRunRepository(this.client);
  final HubClient client;
  @override
  Future<RunTurnDetail> turnDetail(
    String id,
    String session,
    String turn,
  ) async => RunTurnDetail.fromJson(
    await client.getJson(
      '${path(id)}/turns/${Uri.encodeComponent(turn)}/detail?session_id=${Uri.encodeComponent(session)}',
    ),
  );
  String path(String id) => '/api/app/runs/${Uri.encodeComponent(id)}';
  @override
  Stream<RunTimeline> watch(String id) async* {
    while (true) {
      try {
        var timeline = RunTimeline.fromJson(await client.getJson(path(id)));
        yield timeline;
        var connected = false;
        await for (final data in client.openEventStream('${path(id)}/events')) {
          if (!connected) {
            connected = true;
            timeline = RunTimeline.fromJson(await client.getJson(path(id)));
            yield timeline;
          }
          timeline = timeline.apply(jsonDecode(data) as Json);
          yield timeline;
        }
      } on HubUnauthorized {
        rethrow;
      } on HubRequestFailed catch (e) {
        if (e.status == 404) rethrow;
      } on Object {
        /* Reconnect with a fresh snapshot. */
      }
      await Future<void>.delayed(const Duration(seconds: 2));
    }
  }

  @override
  Future<void> action(String id, String action, Json body) async {
    await client.postJson('${path(id)}/$action', body);
  }
}

class DemoRunRepository implements RunRepository {
  DemoRunRepository({this.timeline});
  final RunTimeline? timeline;
  @override
  Future<RunTurnDetail> turnDetail(
    String id,
    String session,
    String turn,
  ) async => RunTurnDetail({
    'available': false,
    'items': [],
    'message': tr('m.data.run_repository.1'),
  });
  @override
  Stream<RunTimeline> watch(String id) async* {
    yield timeline ??
        RunTimeline.fromJson(
          jsonDecode(
            await rootBundle.loadString('contract/fixtures/run_timeline.json'),
          ) as Json,
        );
  }

  @override
  Future<void> action(String id, String action, Json body) async {}
}
