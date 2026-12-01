import 'package:flutter/material.dart';

import '../../design/theme.dart';
import '../../design/tokens.g.dart';
import '../../design/widgets.dart';
import '../../l10n/l10n.dart';

/// 次要动作沿用胶囊和 44px 触区。链接使用同一触区和中性色。
class ThreadAction extends StatelessWidget {
  const ThreadAction(this.label, this.onTap, {super.key, this.pill = false, this.color});
  final String label;
  final VoidCallback? onTap;
  final bool pill;
  final Color? color;

  @override
  Widget build(BuildContext context) {
    final p = context.xw;
    return Semantics(
      button: true,
      enabled: onTap != null,
      child: InkWell(
        onTap: onTap,
        customBorder: const StadiumBorder(),
        child: ConstrainedBox(
          constraints: const BoxConstraints(minHeight: XwSize.touch),
          child: Align(
            widthFactor: 1,
            heightFactor: 1,
            child: DecoratedBox(
              decoration: ShapeDecoration(color: pill ? p.s2 : null, shape: const StadiumBorder()),
              child: Padding(
                padding: EdgeInsets.symmetric(horizontal: pill ? 9 : 4, vertical: 5),
                child: Text(
                  label,
                  style: xwText(
                    pill ? XwText.cap : XwText.sub,
                    weight: FontWeight.w600,
                    color: onTap == null ? p.tx3 : color ?? p.tx2,
                  ),
                ),
              ),
            ),
          ),
        ),
      ),
    );
  }
}

class ThreadRow extends StatelessWidget {
  const ThreadRow(this.title, this.onTap, {super.key, this.subtitle, this.leading, this.trailing});
  final String title;
  final String? subtitle;
  final Widget? leading, trailing;
  final VoidCallback? onTap;
  @override
  Widget build(BuildContext context) {
    final p = context.xw;
    return Semantics(
      button: onTap != null,
      child: InkWell(
        borderRadius: BorderRadius.circular(XwRadius.inner),
        onTap: onTap,
        child: ConstrainedBox(
          constraints: const BoxConstraints(minHeight: XwSize.touch),
          child: Padding(
            padding: const EdgeInsets.symmetric(vertical: 6, horizontal: 8),
            child: Row(
              children: [
                if (leading != null) ...[leading!, const SizedBox(width: 8)],
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    mainAxisSize: MainAxisSize.min,
                    children: [
                      Text(
                        title,
                        style: xwText(XwText.body, color: p.tx, weight: FontWeight.w600),
                      ),
                      if (subtitle != null) Text(subtitle!, style: xwText(XwText.cap, color: p.tx2)),
                    ],
                  ),
                ),
                ?trailing,
              ],
            ),
          ),
        ),
      ),
    );
  }
}

Future<T?> threadSheet<T>(BuildContext context, String title, WidgetBuilder body) {
  final p = context.xw;
  return showModalBottomSheet<T>(
    context: context,
    useSafeArea: true,
    isScrollControlled: true,
    backgroundColor: p.s1,
    barrierColor: p.scrim,
    shape: const RoundedRectangleBorder(
      borderRadius: BorderRadius.vertical(top: Radius.circular(XwRadius.sheet)),
    ),
    builder: (context) => Padding(
      padding: EdgeInsets.only(bottom: MediaQuery.viewInsetsOf(context).bottom),
      child: SafeArea(
        top: false,
        child: ConstrainedBox(
          constraints: BoxConstraints(maxHeight: MediaQuery.sizeOf(context).height * .78),
          // 拖拽条和标题不在滚动区里，任何时候按住它们都能下拉收起；内容超出一屏时，
          // 滚到顶后继续往下拉也收起（否则下拉会被滚动区吃掉，面板关不掉）。
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Padding(
                padding: const EdgeInsets.fromLTRB(XwSpace.cardPad, XwSpace.cardPad, XwSpace.cardPad, XwSpace.gap),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.stretch,
                  children: [
                    Center(
                      child: Container(
                        width: 40,
                        height: 5,
                        decoration: BoxDecoration(
                          color: p.s3,
                          borderRadius: BorderRadius.circular(XwRadius.pill),
                        ),
                      ),
                    ),
                    const SizedBox(height: XwSpace.gap),
                    Text(
                      title,
                      style: xwText(XwText.hQueue, weight: FontWeight.w800, color: p.tx),
                    ),
                  ],
                ),
              ),
              Flexible(
                child: _PullToClose(
                  child: SingleChildScrollView(
                    padding: const EdgeInsets.fromLTRB(XwSpace.cardPad, 0, XwSpace.cardPad, XwSpace.cardPad),
                    child: body(context),
                  ),
                ),
              ),
            ],
          ),
        ),
      ),
    ),
  );
}

/// 内容已滚到顶、手指还在往下拉超过一个触区高度时收起面板。
class _PullToClose extends StatefulWidget {
  const _PullToClose({required this.child});
  final Widget child;
  @override
  State<_PullToClose> createState() => _PullToCloseState();
}

class _PullToCloseState extends State<_PullToClose> {
  double _pulled = 0;
  bool _closing = false;

  @override
  Widget build(BuildContext context) => NotificationListener<ScrollNotification>(
    onNotification: (n) {
      if (n is OverscrollNotification && n.dragDetails != null && n.overscroll < 0) {
        _pulled -= n.overscroll;
        if (_pulled > XwSize.touch && !_closing) {
          _closing = true;
          Navigator.maybePop(context);
        }
      } else if (n is ScrollEndNotification || (n is ScrollUpdateNotification && n.scrollDelta! > 0)) {
        _pulled = 0;
      }
      return false;
    },
    child: widget.child,
  );
}

Future<String?> threadTextInput(BuildContext context, String title, String initial, {int maxLength = 3900, bool singleLine = false}) {
  var value = initial;
  return threadSheet<String>(context, title, (context) {
    final p = context.xw;
    return Column(
      mainAxisSize: MainAxisSize.min,
      children: [
        TextFormField(
          initialValue: initial,
          autofocus: true,
          minLines: singleLine ? 1 : 2,
          maxLines: singleLine ? 1 : 5,
          maxLength: maxLength,
          style: xwText(XwText.body, color: p.tx),
          onChanged: (s) => value = s.trim(),
          decoration: InputDecoration(
            filled: true,
            fillColor: p.s2,
            border: OutlineInputBorder(
              borderSide: BorderSide.none,
              borderRadius: BorderRadius.circular(XwRadius.inner),
            ),
          ),
        ),
        const SizedBox(height: XwSpace.gap),
        Row(
          children: [
            XwButton(label: tr('m.features.thread.thread_controls.1'), onPressed: () => Navigator.pop(context)),
            const SizedBox(width: XwSpace.gap),
            XwButton(
              label: tr('m.features.thread.thread_controls.2'),
              variant: XwButtonVariant.primary,
              onPressed: () {
                if (value.isNotEmpty) Navigator.pop(context, value);
              },
            ),
          ],
        ),
      ],
    );
  });
}
