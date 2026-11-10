import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../design/theme.dart';
import '../../design/tokens.g.dart';
import '../../state/foreground_notice.dart';
import '../../state/push_state.dart';

class ForegroundNoticeBanner extends ConsumerWidget {
  const ForegroundNoticeBanner({super.key, required this.child});
  final Widget child;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final notice = ref.watch(foregroundNoticesProvider);
    final p = context.xw;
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
                child: Material(
                  key: const ValueKey('foreground-notice'),
                  color: p.s2,
                  borderRadius: BorderRadius.circular(XwRadius.card),
                  clipBehavior: Clip.antiAlias,
                  child: Semantics(
                    liveRegion: true,
                    child: ListTile(
                      leading: Icon(Icons.notifications_active_outlined, color: p.run),
                      title: Text(
                        notice.label,
                        style: xwText(XwText.sub, color: p.tx, weight: FontWeight.w700),
                      ),
                      subtitle: notice.title == null
                          ? null
                          : Text(
                              notice.title!,
                              maxLines: 2,
                              overflow: TextOverflow.ellipsis,
                              style: xwText(XwText.cap, color: p.tx2),
                            ),
                      onTap: () =>
                          ref.read(pushControllerProvider.notifier).openForegroundNotice(notice),
                      trailing: IconButton(
                        icon: Icon(Icons.close_rounded, color: p.tx3, semanticLabel: '关闭提醒'),
                        onPressed: ref.read(foregroundNoticesProvider.notifier).clear,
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
