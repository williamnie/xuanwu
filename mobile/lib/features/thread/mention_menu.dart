import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../design/theme.dart';
import '../../design/tokens.g.dart';
import '../../l10n/l10n.dart';
import '../../state/mention.dart';

/// 打 @ 时浮在输入框上方的名单，点一个就写进输入框，不会自己发出去。
class MentionMenu extends ConsumerStatefulWidget {
  const MentionMenu({super.key, required this.input, required this.focus, required this.enabled});
  final TextEditingController input;
  final FocusNode focus;

  /// 只有跟玄武说话才点名，改草稿时 @ 就是普通的字。
  final bool enabled;

  @override
  ConsumerState<MentionMenu> createState() => _MentionMenuState();
}

class _MentionMenuState extends ConsumerState<MentionMenu> {
  bool _asked = false;

  Mention? get _now {
    final selection = widget.input.selection;
    if (!widget.enabled || !widget.focus.hasFocus || !selection.isCollapsed) return null;
    return mentionAt(widget.input.text, selection.baseOffset);
  }

  @override
  void initState() {
    super.initState();
    widget.input.addListener(_look);
    widget.focus.addListener(_look);
  }

  @override
  void dispose() {
    widget.input.removeListener(_look);
    widget.focus.removeListener(_look);
    super.dispose();
  }

  void _look() {
    if (!mounted) return;
    final open = _now != null;
    // 每次重新打 @ 都问一遍，电脑上刚装好、刚修好的也看得到。
    if (open && !_asked) ref.read(agentListProvider.notifier).refresh();
    _asked = open;
    setState(() {});
  }

  void _choose(MentionOption one) {
    final next = _now?.put(one.id);
    if (next != null) widget.input.value = next;
  }

  @override
  Widget build(BuildContext context) {
    final p = context.xw;
    final all = ref.watch(agentListProvider);
    final at = _now;
    final shown = at == null ? const <MentionOption>[] : pickMentions(all, at.word);
    if (shown.isEmpty) return const SizedBox.shrink();
    return Align(
      alignment: Alignment.bottomCenter,
      // 点名单不算点到输入框外面，键盘不收。
      child: TextFieldTapRegion(
        child: Container(
          key: const ValueKey('mention-menu'),
          constraints: const BoxConstraints(maxHeight: XwSize.touch * 6),
          margin: const EdgeInsets.only(bottom: 8),
          decoration: BoxDecoration(
            borderRadius: BorderRadius.circular(XwRadius.card),
            boxShadow: [BoxShadow(color: p.shadow, offset: const Offset(0, XwShadow.y), blurRadius: XwShadow.blur)],
          ),
          child: Material(
            color: p.s2,
            borderRadius: BorderRadius.circular(XwRadius.card),
            clipBehavior: Clip.antiAlias,
            child: ListView(
              shrinkWrap: true,
              padding: const EdgeInsets.symmetric(vertical: 6),
              children: [
                for (final one in shown)
                  InkWell(
                    key: ValueKey('mention-${one.id}'),
                    canRequestFocus: false,
                    onTap: () => _choose(one),
                    child: Container(
                      constraints: const BoxConstraints(minHeight: XwSize.touch),
                      alignment: Alignment.centerLeft,
                      padding: const EdgeInsets.symmetric(horizontal: XwSpace.cardPad, vertical: 6),
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Wrap(spacing: 8, crossAxisAlignment: WrapCrossAlignment.center, children: [
                            Text(one.name, style: xwText(XwText.body, color: one.problem == null ? p.tx : p.tx3, weight: FontWeight.w600)),
                            if (!one.project) Text('@${one.id}', style: xwText(XwText.sub, color: one.problem == null ? p.run : p.tx3, mono: true)),
                          ]),
                          if (one.problem case final why?)
                            Text(tr('m.mention.unusable', {'why': why}), style: xwText(XwText.cap, color: p.tx3)),
                          if (one.project)
                            Text(
                              [tr('m.mention.project', {'where': one.where}), if (one.also.isNotEmpty) tr('m.mention.also', {'names': one.also.join(tr('m.mention.join'))})].join(tr('m.mention.comma')),
                              style: xwText(XwText.cap, color: p.tx3),
                            ),
                        ],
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
}
