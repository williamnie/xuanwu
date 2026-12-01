import '../contract/app_contract.dart';

extension QueuedWork on AppCard {
  bool get isQueued => kind == CardKind.running && (intent == 'queued' || label == '排队中');
}

/// Preserve ordering within each group, including snapshots from older hubs.
List<CardItem> runningWorkItems(Iterable<FeedItem> items) {
  final running = items
      .whereType<CardItem>()
      .where((item) => item.card.kind == CardKind.running)
      .toList();
  return [
    ...running.where((item) => !item.card.isQueued),
    ...running.where((item) => item.card.isQueued),
  ];
}
