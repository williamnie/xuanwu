import 'dart:async';
import 'dart:math' as math;

import 'package:flutter/material.dart';
import 'package:flutter/physics.dart';

import '../../contract/app_contract.dart';
import '../../design/theme.dart';
import '../../design/tokens.g.dart';
import '../../l10n/l10n.dart';

/// Prepare any confirmation first, then await [dismiss] immediately before
/// submitting the decision. Return false for cancellation or failure.
typedef SwipeDecisionCallback = Future<bool> Function(
  CardAction action,
  Future<void> Function() dismiss,
);

/// Horizontal gestures compete with the enclosing scroll view in the gesture
/// arena; taps and vertical drags stay with the card and the scroll view.
class SwipeCard extends StatefulWidget {
  const SwipeCard({
    super.key,
    required this.child,
    required this.onDecision,
    this.primary,
    this.reject,
    this.enabled = true,
  });

  final Widget child;
  final CardAction? primary;
  final CardAction? reject;
  final bool enabled;
  final SwipeDecisionCallback onDecision;

  @override
  State<SwipeCard> createState() => _SwipeCardState();
}

class _SwipeCardState extends State<SwipeCard> with TickerProviderStateMixin {
  late final _movement = AnimationController.unbounded(vsync: this);
  late final _entry = AnimationController(
    vsync: this,
    duration: XwMotion.swipeEnter,
  );
  double _rawDrag = 0;
  double _fade = 1;
  bool _pending = false;
  bool _dragging = false;
  bool _started = false;
  Timer? _recovery;
  bool get _reduced => MediaQuery.disableAnimationsOf(context);
  bool get _canDrag => widget.enabled && !_pending;

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    if (!_started) {
      _started = true;
      if (_reduced) {
        _entry.value = 1;
      } else {
        unawaited(_entry.forward());
      }
    } else if (_reduced) {
      _entry.value = 1;
    }
  }

  @override
  void didUpdateWidget(SwipeCard oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (!widget.enabled && _dragging && !_pending) {
      _dragging = false;
      unawaited(_reset());
    }
  }

  @override
  void dispose() {
    _recovery?.cancel();
    _movement.dispose();
    _entry.dispose();
    super.dispose();
  }

  CardAction? _action(double direction) =>
      direction > 0 ? widget.primary : widget.reject;

  Future<void> _reset() async {
    _rawDrag = 0;
    if (_reduced) {
      _movement.value = 0;
      if (mounted) setState(() => _fade = 1);
      return;
    }
    try {
      await _movement
          .animateWith(
            SpringSimulation(
              const SpringDescription(
                mass: XwSwipe.springMass,
                stiffness: XwSwipe.springStiffness,
                damping: XwSwipe.springDamping,
              ),
              _movement.value,
              0,
              0,
            ),
          )
          .orCancel;
      _movement.value = 0;
    } on TickerCanceled {
      // A new drag, navigation, or a server update can replace this animation.
    }
    if (mounted) setState(() => _fade = 1);
  }

  Future<void> _commit(CardAction action, double direction) async {
    // Snapshot geometry before busy/pending rebuilds invalidate the layout.
    final size = context.size!;
    final exitDistance =
        MediaQuery.sizeOf(context).width + size.width + size.height;
    setState(() => _pending = true);
    var dismissed = false;
    // Keep the original callback while the parent rebuilds its busy state.
    final decide = widget.onDecision;
    try {
      // Rejection can open a reason sheet or the written-feedback composer.
      // Keep the card in place while the user makes that choice.
      if (direction < 0) await _reset();
      if (!mounted) return;
      final accepted = await decide(action, () async {
        if (!mounted || dismissed) return;
        dismissed = true;
        if (_reduced) {
          _movement.value = 0;
          setState(() => _fade = 0);
          await Future<void>.delayed(XwMotion.swipeFade);
        } else {
          // Include the card's height: rotation must clear the viewport too.
          await _movement
              .animateTo(
                direction * exitDistance,
                duration: XwMotion.swipeExit,
                curve: XwMotion.swipeExitCurve,
              )
              .orCancel;
        }
      });
      if (!mounted) return;
      // Successful cards stay out until the repository's authoritative update.
      if (accepted && dismissed) {
        _recovery = Timer(const Duration(seconds: 6), () async {
          if (!mounted) return;
          await _reset();
          if (mounted) setState(() => _pending = false);
        });
        return;
      }
    } on TickerCanceled {
      if (!mounted) return;
    } on Object {
      // The caller owns error presentation; visually restore a failed decision.
    }
    if (!mounted) return;
    await _reset();
    if (mounted) setState(() => _pending = false);
  }

  @override
  Widget build(BuildContext context) {
    return LayoutBuilder(
      builder: (context, constraints) {
        final width = constraints.maxWidth;
        return GestureDetector(
          onHorizontalDragStart: _canDrag
              ? (_) {
                  _movement.stop();
                  _rawDrag = _movement.value;
                  _dragging = true;
                }
              : null,
          onHorizontalDragUpdate: _canDrag
              ? (details) {
                  if (!_dragging) return;
                  _rawDrag += details.delta.dx;
                  _movement.value = _action(_rawDrag) == null
                      ? _rawDrag * XwSwipe.resistance
                      : _rawDrag;
                }
              : null,
          onHorizontalDragEnd: _canDrag
              ? (details) {
                  if (!_dragging) return;
                  _dragging = false;
                  final velocity = details.primaryVelocity ?? 0;
                  final direction = _rawDrag == 0
                      ? velocity.sign
                      : _rawDrag.sign;
                  final action = _action(direction);
                  final farEnough = _rawDrag.abs() >= width * XwSwipe.threshold;
                  final fastEnough =
                      velocity.abs() >= XwSwipe.velocity &&
                      velocity.sign == direction;
                  if (action != null && (farEnough || fastEnough)) {
                    unawaited(_commit(action, direction));
                  } else {
                    unawaited(_reset());
                  }
                }
              : null,
          onHorizontalDragCancel: () {
            _dragging = false;
            if (!_pending) unawaited(_reset());
          },
          child: AnimatedBuilder(
            animation: Listenable.merge([_movement, _entry]),
            builder: (context, _) {
              final offset = _movement.value;
              final action = offset == 0 ? null : _action(offset);
              final progress = (offset.abs() / (width * XwSwipe.threshold))
                  .clamp(0.0, 1.0);
              final entering = XwMotion.swipeEnterCurve.transform(_entry.value);
              final rotation = _reduced
                  ? 0.0
                  : (offset / width).clamp(-1.0, 1.0) *
                        XwSwipe.maxRotationDegrees *
                        math.pi /
                        180;
              return Transform.translate(
                offset: Offset(
                  _reduced ? 0 : offset,
                  _reduced ? 0 : XwSpace.gap * (1 - entering),
                ),
                child: Transform.rotate(
                  angle: rotation,
                  alignment: Alignment.bottomCenter,
                  child: Transform.scale(
                    scale: _reduced
                        ? 1
                        : XwSwipe.entryScale +
                              (1 - XwSwipe.entryScale) * entering,
                    alignment: Alignment.bottomCenter,
                    child: AnimatedOpacity(
                      duration: XwMotion.swipeFade,
                      opacity: _fade,
                      child: AbsorbPointer(
                        absorbing: _pending,
                        child: Stack(
                          children: [
                            widget.child,
                            if (action != null)
                              Positioned.fill(
                                child: IgnorePointer(
                                  child: Opacity(
                                    opacity: progress,
                                    child: DecoratedBox(
                                      decoration: BoxDecoration(
                                        border: Border.all(
                                          color: offset > 0
                                              ? context.xw.good
                                              : context.xw.bad,
                                          width: 2,
                                        ),
                                        borderRadius: BorderRadius.circular(
                                          XwRadius.card,
                                        ),
                                      ),
                                      child: Align(
                                        alignment: offset > 0
                                            ? Alignment.topLeft
                                            : Alignment.topRight,
                                        child: Padding(
                                          padding: const EdgeInsets.all(
                                            XwSpace.cardPad,
                                          ),
                                          child: Container(
                                            padding: const EdgeInsets.symmetric(
                                              horizontal: XwSpace.gap,
                                              vertical: XwSpace.gap / 2,
                                            ),
                                            decoration: BoxDecoration(
                                              color: context.xw.s1,
                                              border: Border.all(
                                                color: offset > 0
                                                    ? context.xw.good
                                                    : context.xw.bad,
                                                width: 2,
                                              ),
                                              borderRadius:
                                                  BorderRadius.circular(
                                                    XwRadius.tool,
                                                  ),
                                            ),
                                            child: Text(
                                              offset < 0 &&
                                                      action.label
                                                          .trim()
                                                          .isEmpty
                                                  ? tr('m.features.feed.swipe_card.1')
                                                  : action.label,
                                              style: xwText(
                                                XwText.hQueue,
                                                weight: FontWeight.w800,
                                                color: offset > 0
                                                    ? context.xw.good
                                                    : context.xw.bad,
                                              ),
                                            ),
                                          ),
                                        ),
                                      ),
                                    ),
                                  ),
                                ),
                              ),
                          ],
                        ),
                      ),
                    ),
                  ),
                ),
              );
            },
          ),
        );
      },
    );
  }
}
