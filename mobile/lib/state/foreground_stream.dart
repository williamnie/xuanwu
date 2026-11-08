import 'dart:async';

import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../app/providers.dart';
import '../data/hub_client.dart';

/// Pause transport without rebuilding the provider or dropping its last snapshot.
/// Each resume requests a fresh snapshot, while the page keeps showing old data.
Stream<T> foregroundStream<T>(Ref ref, Stream<T> Function() connect) {
  final output = StreamController<T>();
  StreamSubscription<T>? subscription;
  var generation = 0;

  void stop() {
    generation++;
    final old = subscription;
    subscription = null;
    unawaited(old?.cancel());
  }

  void start() {
    final current = generation;
    subscription = connect().listen(
      (snapshot) {
        if (ref.mounted && generation == current) output.add(snapshot);
      },
      onError: (Object error, StackTrace stack) {
        if (!ref.mounted || generation != current) return;
        output.addError(error, stack);
        if (error is HubUnauthorized) {
          unawaited(ref.read(hubConnectionProvider.notifier).disconnect());
        }
      },
    );
  }

  ref.listen(appForegroundProvider, (_, foreground) {
    stop();
    if (foreground) start();
  });
  ref.onDispose(() {
    stop();
    unawaited(output.close());
  });
  if (ref.read(appForegroundProvider)) start();
  return output.stream;
}
