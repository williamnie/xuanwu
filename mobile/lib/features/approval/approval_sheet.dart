import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../app/providers.dart';
import '../../app/router.dart' show threadHomeRouteName;
import '../../contract/app_contract.dart';
import '../../design/theme.dart';
import '../../design/tokens.g.dart';
import '../../state/feed_state.dart';
import '../feed/card_view.dart';
import '../../data/hub_client.dart' show userFacingError;
import '../../l10n/l10n.dart';

/// 主动弹出 coding agent 的权限请求（ADR 2.10，设计稿 17）。
///
/// 包在 `MaterialApp.router` 的 builder 外层：前台时每来一张新的权限卡就弹一次底部面板；
/// 同一张卡只弹一次，关掉后仍留在对话流和 run 视图顶部。正在看这个 run 时不弹（顶部已有同一张卡）。
class ApprovalGate extends ConsumerStatefulWidget {
  const ApprovalGate({super.key, required this.router, required this.child});

  final GoRouter router;
  final Widget child;

  @override
  ConsumerState<ApprovalGate> createState() => _ApprovalGateState();
}

class _ApprovalGateState extends ConsumerState<ApprovalGate> {
  final _seen = <String>{};
  bool _open = false;

  @override
  Widget build(BuildContext context) {
    final active = demoMode ? !ref.watch(demoPairingExpiredProvider) : ref.watch(hubConnectionProvider) != null;
    if (active) {
      ref.listen(feedControllerProvider, (_, next) => _schedule(next));
      ref.listen(appForegroundProvider, (_, foreground) {
        if (foreground) _schedule(ref.read(feedControllerProvider));
      });
    }
    return widget.child;
  }

  void _schedule(FeedState state) => WidgetsBinding.instance.addPostFrameCallback((_) {
        if (mounted) _maybeShow(state);
      });

  void _maybeShow(FeedState state) {
    final pending = [
      for (final item in state.items)
        if (item is CardItem && item.card.isAgentPermission) item.card,
    ];
    // 处理掉的卡忘掉；以后再出现（例如提交失败后重新等待）可以再弹。
    _seen.retainAll(pending.map((c) => c.id));
    if (_open || !ref.read(appForegroundProvider)) return;
    if (demoMode ? ref.read(demoPairingExpiredProvider) : ref.read(hubConnectionProvider) == null) return;
    final navigator = widget.router.routerDelegate.navigatorKey.currentContext;
    if (navigator == null || widget.router.routerDelegate.currentConfiguration.isEmpty) return;
    // 首页让权限请求留在「眼下这件」，弹层会遮挡正在处理的草稿并绕开防连点。
    if (widget.router.state.name == threadHomeRouteName || widget.router.state.uri.path == '/pair') return;
    for (final card in pending) {
      if (!_seen.add(card.id)) continue;
      if (_viewingRun(card)) continue;
      _open = true;
      HapticFeedback.mediumImpact();
      showApprovalSheet(navigator, card.id, widget.router).whenComplete(() {
        _open = false;
        if (mounted) _maybeShow(ref.read(feedControllerProvider));
      });
      return;
    }
  }

  bool _viewingRun(AppCard card) {
    final runId = card.runRef?.runId;
    if (runId == null) return false;
    final path = widget.router.state.uri.path;
    return path == '/run/$runId' || path == '/run/${Uri.encodeComponent(runId)}';
  }
}

/// 授权面板：直接复用卡片（同一张卡、同一套按钮），卡被别处处理掉时自动收起。
Future<void> showApprovalSheet(BuildContext context, String cardId, GoRouter router) {
  final p = context.xw;
  return showModalBottomSheet<void>(
    context: context,
    isScrollControlled: true,
    backgroundColor: p.s1,
    barrierColor: p.scrim,
    shape: const RoundedRectangleBorder(borderRadius: BorderRadius.vertical(top: Radius.circular(XwRadius.sheet))),
    showDragHandle: true,
    builder: (_) => ApprovalSheet(cardId: cardId, router: router),
  );
}

class ApprovalSheet extends ConsumerStatefulWidget {
  const ApprovalSheet({super.key, required this.cardId, required this.router});

  final String cardId;
  final GoRouter router;

  @override
  ConsumerState<ApprovalSheet> createState() => _ApprovalSheetState();
}

class _ApprovalSheetState extends ConsumerState<ApprovalSheet> {
  bool _busy = false;
  bool _closing = false;
  String? _error;

  void _close() {
    if (_closing || !mounted) return;
    _closing = true;
    Navigator.of(context).pop();
  }

  @override
  Widget build(BuildContext context) {
    final p = context.xw;
    final state = ref.watch(feedControllerProvider);
    AppCard? card;
    for (final item in state.items) {
      if (item is CardItem && item.card.id == widget.cardId) card = item.card;
    }
    if (card == null) {
      // 已在桌面、IM 或 run 视图里处理，或 run 已结束。
      WidgetsBinding.instance.addPostFrameCallback((_) => _close());
      return const SizedBox.shrink();
    }
    final current = card;
    return SafeArea(
      child: Padding(
        padding: const EdgeInsets.fromLTRB(4, 0, 4, XwSpace.gap),
        child: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.stretch, children: [
          Padding(
            padding: const EdgeInsets.symmetric(horizontal: XwSpace.cardPad),
            child: Text(tr('m.features.approval.approval_sheet.1', {'v': current.runRef?.agent ?? 'agent'}),
                style: xwText(XwText.sub, color: p.tx2)),
          ),
          AbsorbPointer(
            absorbing: _busy,
            child: CardView(
              card: current,
              onDecision: (card, action, {choiceId}) => _decide(card, action, choiceId),
              onOpenRun: current.runRef == null
                  ? null
                  : () {
                      _close();
                      widget.router.push('/run/${Uri.encodeComponent(current.runRef!.runId)}');
                    },
            ),
          ),
          if (_error != null)
            Padding(
              padding: const EdgeInsets.symmetric(horizontal: XwSpace.cardPad),
              child: Text(_error!, style: xwText(XwText.cap, color: p.bad)),
            ),
          TextButton(
            onPressed: _busy ? null : _close,
            child: Text(tr('m.features.approval.approval_sheet.2'), style: xwText(XwText.sub, color: p.tx2)),
          ),
        ]),
      ),
    );
  }

  Future<void> _decide(AppCard card, CardAction action, String? choiceId) async {
    if (_busy) return;
    setState(() { _busy = true; _error = null; });
    try {
      await ref.read(feedControllerProvider.notifier).decide(card, action.decision, choiceId: choiceId);
      _close();
    } on Object catch (error) {
      if (mounted) setState(() => _error = userFacingError(error));
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }
}
