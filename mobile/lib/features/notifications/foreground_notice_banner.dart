import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../design/theme.dart';
import '../../design/tokens.g.dart';
import '../../state/foreground_notice.dart';
import '../../state/push_state.dart';
import '../../l10n/l10n.dart';

class ForegroundNoticeBanner extends ConsumerWidget {
  const ForegroundNoticeBanner({super.key, required this.child});
  final Widget child;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final notice = ref.watch(foregroundNoticesProvider);
    final p = context.xw;
    void dismiss() {
      if (identical(ref.read(foregroundNoticesProvider), notice)) {
        ref.read(foregroundNoticesProvider.notifier).clear();
      }
    }

    Widget swipe(DismissDirection direction, Widget child) => Dismissible(
      key: ObjectKey(notice),
      direction: direction,
      movementDuration: XwMotion.swipeExit,
      resizeDuration: null,
      dismissThresholds: const {
        DismissDirection.up: XwSwipe.threshold,
        DismissDirection.startToEnd: XwSwipe.threshold,
        DismissDirection.endToStart: XwSwipe.threshold,
      },
      onDismissed: (_) => dismiss(),
      child: child,
    );

    return ColoredBox(
      color: p.bg,
      child: Column(
        children: [
          if (notice != null)
            SafeArea(
              bottom: false,
              child: Padding(
                padding: const EdgeInsets.symmetric(
                  horizontal: XwSpace.gutter,
                  vertical: XwSpace.gap / 2,
                ),
                child: swipe(
                  DismissDirection.up,
                  swipe(
                    DismissDirection.horizontal,
                    Material(
                      key: const ValueKey('foreground-notice'),
                      color: p.run,
                      borderRadius: BorderRadius.circular(XwRadius.card),
                      clipBehavior: Clip.antiAlias,
                      child: Semantics(
                        liveRegion: true,
                        child: ListTile(
                          leading: Icon(Icons.notifications_active_outlined, color: p.onRun),
                          title: Text(
                            notice.label,
                            style: xwText(XwText.sub, color: p.onRun, weight: FontWeight.w700),
                          ),
                          subtitle: notice.title == null
                              ? null
                              : Text(
                                  notice.title!,
                                  maxLines: 2,
                                  overflow: TextOverflow.ellipsis,
                                  style: xwText(XwText.sub, color: p.onRun),
                                ),
                          onTap: () => ref
                              .read(pushControllerProvider.notifier)
                              .openForegroundNotice(notice),
                          trailing: IconButton(
                            icon: Icon(Icons.close_rounded, color: p.onRun, semanticLabel: tr('m.features.notifications.foreground_notice_banner.1')),
                            onPressed: dismiss,
                          ),
                        ),
                      ),
                    ),
                  ),
                ),
              ),
            ),
          Expanded(
            child: MediaQuery.removePadding(
              context: context,
              removeTop: notice != null,
              child: child,
            ),
          ),
        ],
      ),
    );
  }
}
