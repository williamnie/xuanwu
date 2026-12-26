import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../app/providers.dart';
import '../../contract/app_contract.dart';
import '../../data/feed_repository.dart';
import '../../data/hub_client.dart' show userFacingError;
import '../../design/theme.dart';
import '../../design/tokens.g.dart';
import '../../design/widgets.dart';
import '../../l10n/l10n.dart';
import '../../state/feed_state.dart';

/// 输入框上方的倒计时：写明要做什么、还剩几秒，按取消就不做，不经过模型。
/// 真画到屏幕上、App 也开在眼前，才告诉玄武「看见了」，从那时起数。
class CountdownStrip extends ConsumerStatefulWidget {
  const CountdownStrip({super.key});

  @override
  ConsumerState<CountdownStrip> createState() => _CountdownStripState();
}

class _CountdownStripState extends ConsumerState<CountdownStrip> {
  final _reported = <String, String>{};
  final _cancelling = <String>{};
  Duration _ahead = Duration.zero;
  Timer? _tick;
  String? _error;

  @override
  void dispose() {
    _tick?.cancel();
    super.dispose();
  }

  void _report(List<AppCard> cards) {
    _reported.removeWhere((id, _) => !cards.any((card) => card.id == id));
    final repo = ref.read(feedRepositoryProvider);
    if (repo is! CountdownRepository) return;
    if (!ref.read(appForegroundProvider) || ModalRoute.of(context)?.isCurrent == false) return;
    for (final card in cards) {
      if (_reported[card.id] == card.updatedAt) continue;
      _reported[card.id] = card.updatedAt;
      unawaited((repo as CountdownRepository).reportShown(card).then((ahead) {
        if (mounted) setState(() => _ahead = ahead);
      }, onError: (Object _) {
        // 没报上去就还没开始数，稍后再报。
        Timer(const Duration(seconds: 1), () {
          if (!mounted || _reported[card.id] != card.updatedAt) return;
          setState(() => _reported.remove(card.id));
        });
      }));
    }
  }

  Future<void> _cancel(AppCard card) async {
    setState(() { _cancelling.add(card.id); _error = null; });
    try {
      await ref.read(feedControllerProvider.notifier).decide(card, Decision.reject);
    } on Object catch (error) {
      if (mounted) setState(() => _error = tr('m.countdown.failed', {'v': userFacingError(error)}));
    } finally {
      if (mounted) setState(() => _cancelling.remove(card.id));
    }
  }

  @override
  Widget build(BuildContext context) {
    final p = context.xw;
    ref.watch(appForegroundProvider);
    final cards = [
      for (final item in ref.watch(feedControllerProvider).items)
        if (item is CardItem && item.card.isCountdown) item.card,
    ];
    if (cards.isEmpty) {
      _tick?.cancel();
      _tick = null;
      _reported.clear();
      _error = null;
      return const SizedBox.shrink();
    }
    WidgetsBinding.instance.addPostFrameCallback((_) { if (mounted) _report(cards); });
    final counting = cards.any((card) => card.expiresAt != null);
    if (counting) {
      _tick ??= Timer.periodic(const Duration(milliseconds: 250), (_) { if (mounted) setState(() {}); });
    } else {
      _tick?.cancel();
      _tick = null;
    }
    String left(AppCard card) {
      final due = card.expiresAt;
      if (due == null) return card.progress?.stage ?? tr('m.countdown.ready');
      final ms = DateTime.parse(due).difference(DateTime.now().add(_ahead)).inMilliseconds;
      return ms <= 0 ? tr('m.countdown.soon') : tr('m.countdown.left', {'n': (ms / 1000).ceil()});
    }

    return Column(key: const ValueKey('countdown-strip'), mainAxisSize: MainAxisSize.min, children: [
      for (final card in cards)
        Padding(
          padding: const EdgeInsets.only(bottom: 8),
          child: XwCard(
            head: XwCardHead(tone: CardTone.wait, icon: Icons.hourglass_top_rounded, label: card.label),
            child: Row(children: [
              Expanded(
                child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                  Text(card.headline, maxLines: 4, overflow: TextOverflow.ellipsis, style: xwText(XwText.body, color: p.tx, weight: FontWeight.w600)),
                  const SizedBox(height: 4),
                  Text(left(card), style: xwText(XwText.sub, color: p.wait, weight: FontWeight.w700)),
                ]),
              ),
              const SizedBox(width: XwSpace.gap),
              XwButton(
                key: ValueKey('countdown-cancel-${card.id}'),
                expand: false,
                label: tr('m.countdown.cancel'),
                onPressed: _cancelling.contains(card.id) ? null : () => _cancel(card),
              ),
            ]),
          ),
        ),
      if (_error != null)
        Padding(padding: const EdgeInsets.only(bottom: 8), child: Text(_error!, style: xwText(XwText.cap, color: p.bad))),
    ]);
  }
}
