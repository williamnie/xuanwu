import 'package:flutter/material.dart';

import '../../design/theme.dart';
import '../../design/tokens.g.dart';
import '../../design/widgets.dart';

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
          child: SingleChildScrollView(
            padding: const EdgeInsets.all(XwSpace.cardPad),
            child: Column(
              mainAxisSize: MainAxisSize.min,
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
                const SizedBox(height: XwSpace.gap),
                body(context),
              ],
            ),
          ),
        ),
      ),
    ),
  );
}

Future<String?> threadTextInput(BuildContext context, String title, String initial) {
  var value = initial;
  return threadSheet<String>(context, title, (context) {
    final p = context.xw;
    return Column(
      mainAxisSize: MainAxisSize.min,
      children: [
        TextFormField(
          initialValue: initial,
          autofocus: true,
          minLines: 2,
          maxLines: 5,
          maxLength: 3900,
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
            XwButton(label: '取消', onPressed: () => Navigator.pop(context)),
            const SizedBox(width: XwSpace.gap),
            XwButton(
              label: '确定',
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
