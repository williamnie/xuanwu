import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../contract/run_turn_detail.dart';
import 'run_state.dart';

final runTurnDetailProvider = FutureProvider.autoDispose
    .family<RunTurnDetail, ({String run, String session, String turn})>((
      ref,
      key,
    ) {
      return ref
          .watch(runRepositoryProvider)
          .turnDetail(key.run, key.session, key.turn);
    });
