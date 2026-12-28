/// 玄夜 · 萤火的基础组件。设计依据：docs/design/mobile-app/（README 的「实现时要守的规则」）。
library;

import 'dart:async';
import 'package:flutter/material.dart';

import '../contract/app_contract.dart';
import 'theme.dart';
import 'tokens.g.dart';
import '../l10n/l10n.dart';

/// 玄武的光点。萤火色只出现在这里和主按钮上。
class XwOrb extends StatelessWidget {
  const XwOrb({super.key, this.size = 12});

  final double size;

  @override
  Widget build(BuildContext context) {
    final p = context.xw;
    return Container(
      width: size,
      height: size,
      decoration: BoxDecoration(
        color: p.spark,
        shape: BoxShape.circle,
        boxShadow: [
          BoxShadow(color: p.accentSoft, spreadRadius: size * 0.42),
          BoxShadow(color: p.accentSoft, blurRadius: size * 1.5),
        ],
      ),
    );
  }
}

enum XwButtonVariant {
  /// 萤火主按钮：一张卡最多一个。
  primary,

  /// 次按钮。
  ghost,

  /// 跟 code agent 说话相关的动作（水蓝）。
  run,
}

/// 胶囊按钮，高 52。
class XwButton extends StatelessWidget {
  const XwButton({super.key, required this.label, required this.onPressed, this.variant = XwButtonVariant.ghost, this.expand = true, this.middleEllipsis = false});

  final String label;
  final VoidCallback? onPressed;
  final XwButtonVariant variant;
  final bool expand;
  final bool middleEllipsis;

  @override
  Widget build(BuildContext context) {
    final p = context.xw;
    final (bg, fg) = switch (variant) {
      XwButtonVariant.primary => (p.accent, p.onAccent),
      XwButtonVariant.ghost => (p.s2, p.tx),
      XwButtonVariant.run => (p.run, p.onRun),
    };
    final button = SizedBox(
      height: XwSize.control,
      child: TextButton(
        onPressed: onPressed,
        style: TextButton.styleFrom(
          backgroundColor: bg,
          foregroundColor: fg,
          disabledForegroundColor: p.tx,
          disabledBackgroundColor: p.s2,
          shape: const StadiumBorder(),
          padding: const EdgeInsets.symmetric(horizontal: 18),
          textStyle: xwText(XwText.body, weight: FontWeight.w700),
        ),
        child: middleEllipsis ? _MiddleEllipsis(label) : Text(label, maxLines: 1, overflow: TextOverflow.ellipsis),
      ),
    );
    return expand ? Expanded(child: button) : button;
  }
}

/// 保留动作和去向结尾；完整去向同时供读屏和长按查看。
class _MiddleEllipsis extends StatelessWidget {
  const _MiddleEllipsis(this.label);
  final String label;
  @override
  Widget build(BuildContext context) => LayoutBuilder(builder: (context, constraints) {
    final measure = TextPainter(textDirection: Directionality.of(context), maxLines: 1,
        textScaler: MediaQuery.textScalerOf(context));
    final style = DefaultTextStyle.of(context).style;
    bool fits(String text) {
      measure.text = TextSpan(text: text, style: style);
      measure.layout();
      return measure.width <= constraints.maxWidth;
    }
    var visible = label;
    if (!fits(label)) {
      final parts = label.characters.toList();
      var low = 0, high = parts.length - 1;
      String shorten(int count) {
        final tail = count ~/ 3;
        return '${parts.take(count - tail).join()}…${parts.skip(parts.length - tail).join()}';
      }
      while (low < high) {
        final mid = (low + high + 1) ~/ 2;
        if (fits(shorten(mid))) { low = mid; } else { high = mid - 1; }
      }
      visible = shorten(low);
    }
    measure.dispose();
    return visible == label ? Text(label, maxLines: 1) : Tooltip(message: label, excludeFromSemantics: true,
        child: Text(visible, semanticsLabel: label, maxLines: 1));
  });
}

/// 文字链接（萤火字或水蓝字），点击区域至少 44。
class XwLink extends StatelessWidget {
  const XwLink({super.key, required this.label, required this.onTap, this.run = false});

  final String label;
  final VoidCallback onTap;
  final bool run;

  @override
  Widget build(BuildContext context) {
    final p = context.xw;
    return InkWell(
      onTap: onTap,
      borderRadius: BorderRadius.circular(8),
      child: ConstrainedBox(
        constraints: const BoxConstraints(minHeight: XwSize.touch),
        child: Align(
          alignment: Alignment.centerLeft,
          widthFactor: 1,
          child: Text(label, style: xwText(XwText.sub, weight: FontWeight.w600, color: run ? p.run : p.accentInk)),
        ),
      ),
    );
  }
}

/// 卡片顶部的状态标签。
class XwStatusPill extends StatelessWidget {
  const XwStatusPill({super.key, required this.tone, required this.label, this.showDot = true});

  final CardTone tone;
  final String label;
  final bool showDot;

  @override
  Widget build(BuildContext context) {
    final (fg, bg) = toneColors(context.xw, tone);
    return Container(
      height: 28,
      padding: const EdgeInsets.symmetric(horizontal: 12),
      decoration: BoxDecoration(color: bg, borderRadius: BorderRadius.circular(XwRadius.pill)),
      child: Row(mainAxisSize: MainAxisSize.min, children: [
        if (showDot) ...[
          Container(width: 8, height: 8, decoration: BoxDecoration(color: fg, shape: BoxShape.circle)),
          const SizedBox(width: 6),
        ],
        Text(label, style: xwText(XwText.cap, weight: FontWeight.w700, color: fg, height: 1.2)),
      ]),
    );
  }
}

/// 色调的（前景，淡底）：胶囊和卡头共用。
(Color, Color) toneColors(XwPalette p, CardTone tone) => switch (tone) {
  CardTone.wait => (p.wait, p.waitSoft),
  CardTone.run => (p.run, p.runSoft),
  CardTone.problem => (p.bad, p.badSoft),
  CardTone.done => (p.good, p.s2),
  CardTone.xuanwu => (p.accentInk, p.accentSoft),
};

/// 卡片类型图标（设计稿 32 · C）：扫一眼分出回复、技能、授权、交付……只用 Material 线条图标。
IconData cardTypeIcon(AppCard card) {
  final label = card.label;
  if (card.isSkillCandidate) return Icons.lightbulb_outline;
  if (card.isAgentPermission) return Icons.vpn_key_outlined;
  if (card.isAgentSession) return Icons.terminal_rounded;
  if (card.soulChange != null) return Icons.psychology_outlined;
  if (card.kind == CardKind.delivered) return Icons.check_circle_outline;
  if (card.kind == CardKind.running) return Icons.autorenew_rounded;
  // intent 不随 hub 语言变；旧 hub 没有 intent 时按中文标签猜。
  switch (card.intent) {
    case 'acceptance': return Icons.fact_check_outlined;
    case 'reply' || 'review': return Icons.chat_bubble_outline;
    case _ when card.isSpoken: return Icons.chat_bubble_outline;
    case 'todo': return Icons.checklist_rounded;
    case 'reminder': return Icons.notifications_none_rounded;
    case 'skill_run': return Icons.auto_awesome_outlined;
    case 'plan' || 'task': return Icons.assignment_outlined;
  }
  if (card.reviewKind != null || label.contains('验收')) return Icons.fact_check_outlined;
  if (label.contains('回复') || label.contains('审查') || card.primary?.label == '发送') return Icons.chat_bubble_outline;
  if (label.contains('待办')) return Icons.checklist_rounded;
  if (label.contains('提醒')) return Icons.notifications_none_rounded;
  if (label.contains('做法')) return Icons.auto_awesome_outlined;
  if (label.contains('计划') || label.contains('任务')) return Icons.assignment_outlined;
  return Icons.help_outline_rounded;
}

/// 卡头（设计稿 33 · C）：一行 [height] 高，铺色调的淡底，类型图标 + 标签用色调前景；不用侧边条。
/// [tone] 为空时用中性底（待办：只是提醒，不等你定）。
class XwCardHead extends StatelessWidget {
  const XwCardHead({super.key, required this.tone, required this.icon, required this.label, this.trailing, this.inset = XwSpace.cardPad});

  static const double height = 36;

  /// 左右内边距，和卡片正文对齐。
  final double inset;

  final CardTone? tone;
  final IconData icon;
  final String label;
  final Widget? trailing;

  @override
  Widget build(BuildContext context) {
    final p = context.xw;
    final (fg, bg) = tone == null ? (p.tx2, p.s2) : toneColors(p, tone!);
    return Semantics(
      container: true,
      label: label,
      child: ColoredBox(
        color: bg,
        child: ConstrainedBox(
          constraints: const BoxConstraints(minHeight: height),
          child: Padding(
            padding: EdgeInsets.symmetric(horizontal: inset, vertical: 4),
            child: Row(children: [
              ExcludeSemantics(child: Icon(icon, size: 16, color: fg)),
              const SizedBox(width: 6),
              Expanded(
                child: ExcludeSemantics(
                  child: Text(label, maxLines: 1, overflow: TextOverflow.ellipsis,
                      style: xwText(XwText.cap, weight: FontWeight.w700, color: fg, height: 1.2)),
                ),
              ),
              if (trailing != null) ...[const SizedBox(width: 8), trailing!],
            ]),
          ),
        ),
      ),
    );
  }
}

/// 卡片容器：圆角 22，卡片底色。有 [head] 时卡头贴顶铺满、随圆角裁切，正文仍按 [padding]。
/// [flexibleBody]：正文放进 Flexible（父级给了有限高度、正文自己滚动时用，如停靠卡）。
class XwCard extends StatelessWidget {
  const XwCard({super.key, required this.child, this.padding = const EdgeInsets.all(XwSpace.cardPad), this.head, this.flexibleBody = false});

  final Widget child;
  final EdgeInsets padding;
  final Widget? head;
  final bool flexibleBody;

  @override
  Widget build(BuildContext context) {
    final radius = BorderRadius.circular(XwRadius.card);
    final body = Padding(padding: padding, child: child);
    if (head == null) {
      return DecoratedBox(decoration: BoxDecoration(color: context.xw.s1, borderRadius: radius), child: body);
    }
    return ClipRRect(
      borderRadius: radius,
      child: ColoredBox(
        color: context.xw.s1,
        child: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.stretch, children: [
          head!,
          flexibleBody ? Flexible(child: body) : body,
        ]),
      ),
    );
  }
}

enum FeedFilter { all, waiting, running }

/// 顶部「全部 / 等你 / 在跑」分段筛选（ADR 2.1：筛选，不是跳页）。
class XwFilterBar extends StatelessWidget {
  const XwFilterBar({super.key, required this.selected, required this.status, required this.onChanged});

  final FeedFilter selected;
  final AppStatus status;
  final ValueChanged<FeedFilter> onChanged;

  @override
  Widget build(BuildContext context) {
    final p = context.xw;
    Widget segment(FeedFilter filter, String label, Color? dot) {
      final on = filter == selected;
      return Expanded(
        child: Semantics(
          selected: on,
          button: true,
          child: InkWell(
            onTap: () => onChanged(filter),
            borderRadius: BorderRadius.circular(XwRadius.pill),
            child: Container(
              height: XwSize.touch,
              decoration: BoxDecoration(color: on ? p.tx : Colors.transparent, borderRadius: BorderRadius.circular(XwRadius.pill)),
              alignment: Alignment.center,
              child: Row(mainAxisSize: MainAxisSize.min, children: [
                if (dot != null) ...[
                  Container(width: 8, height: 8, decoration: BoxDecoration(color: dot, shape: BoxShape.circle)),
                  const SizedBox(width: 6),
                ],
                Text(label, style: xwText(XwText.sub, weight: FontWeight.w600, color: on ? p.bg : p.tx2, height: 1.2)),
              ]),
            ),
          ),
        ),
      );
    }

    return Container(
      padding: const EdgeInsets.all(4),
      decoration: BoxDecoration(color: p.s1, borderRadius: BorderRadius.circular(XwRadius.pill)),
      child: Row(children: [
        segment(FeedFilter.all, tr('m.design.widgets.1'), null),
        const SizedBox(width: 4),
        segment(FeedFilter.waiting, tr('m.design.widgets.2', {'waiting': status.waiting}), status.waiting > 0 ? p.wait : null),
        const SizedBox(width: 4),
        segment(FeedFilter.running, tr('m.design.widgets.3', {'running': status.running}), status.running > 0 ? p.run : null),
      ]),
    );
  }
}

/// 底部悬浮输入框。`run: true` 时是「直接对 code agent 说」，描边与发送键用水蓝（ADR 2.8）。
/// 设计 31 A：[leading] 是左侧「+」；[top] 是附件缩略图，有它时输入框从胶囊变成 card 圆角。
/// [allowEmpty] 允许只发附件不说话；[sendBlocked] 时发送键置灰（附件还在传或有失败）。
class XwComposer extends StatefulWidget {
  const XwComposer({super.key, required this.hint, required this.onSubmit, this.run = false, this.textController, this.focusNode, this.revising = false, this.enabled = true, this.chat = false,
    this.leading, this.top, this.centerOverride, this.trailing, this.allowEmpty = false, this.sendBlocked = false});

  final Widget? leading, top, centerOverride, trailing;
  final bool allowEmpty, sendBlocked;

  final String hint;
  final FutureOr<void> Function(String) onSubmit;
  final FocusNode? focusNode;
  final bool revising;
  final bool enabled, chat;
  final bool run;

  final TextEditingController? textController;

  @override
  State<XwComposer> createState() => _XwComposerState();
}

class _XwComposerState extends State<XwComposer> {
  late final _controller = widget.textController ?? TextEditingController();
  @override
  void initState() { super.initState(); _controller.addListener(_changed); }
  void _changed() { if (mounted) setState(() {}); }
  bool _sending = false;

  @override
  void dispose() {
    _controller.removeListener(_changed);
    if (widget.textController == null) _controller.dispose();
    super.dispose();
  }

  Future<void> _submit() async {
    final text = _controller.text.trim();
    if ((text.isEmpty && !widget.allowEmpty) || _sending || !widget.enabled || widget.sendBlocked) return;
    setState(() => _sending = true);
    try {
      if (widget.chat) _controller.clear();
      await widget.onSubmit(text);
      if (mounted && !widget.chat) _controller.clear();
    } on Object {
      if (mounted && widget.chat) _controller.text = text;
    } finally { if (mounted) setState(() => _sending = false); }
  }

  @override
  Widget build(BuildContext context) {
    final p = context.xw;
    final actionBg = widget.run ? p.run : p.accent;
    final actionFg = widget.run ? p.onRun : p.onAccent;
    final waiting = widget.chat && _sending;
    final field = TextField(
      controller: _controller,
      focusNode: widget.focusNode,
      enabled: widget.enabled && !_sending,
      onSubmitted: (_) => _submit(),
      textInputAction: TextInputAction.send,
      style: xwText(XwText.body, color: p.tx),
      cursorColor: widget.run ? p.run : p.spark,
      decoration: InputDecoration(
        hintText: waiting ? tr('m.design.widgets.4') : widget.hint,
        hintStyle: xwText(XwText.body, color: p.tx3),
        border: InputBorder.none,
        isCollapsed: true,
      ),
    );
    final useCenterOverride = widget.centerOverride != null && !waiting;
    final hasInput = _controller.text.trim().isNotEmpty || widget.allowEmpty || widget.top != null || waiting;
    final showSend = !useCenterOverride && (widget.trailing == null || hasInput);
    final row = Row(children: [
        if (widget.leading case final leading?) ...[leading, const SizedBox(width: 6)],
        Expanded(child: useCenterOverride ? widget.centerOverride! : field),
        if (widget.trailing case final trailing?) ...[const SizedBox(width: 6), trailing],
        if (showSend) ...[
          const SizedBox(width: 6),
          SizedBox.square(
            dimension: XwSize.control,
            child: IconButton(
              onPressed: _sending || !widget.enabled || widget.sendBlocked ? null : _submit,
              tooltip: tr('m.common.send'),
              style: IconButton.styleFrom(backgroundColor: actionBg, foregroundColor: actionFg, disabledBackgroundColor: p.s2, disabledForegroundColor: p.tx3, shape: const CircleBorder()),
              icon: waiting ? SizedBox.square(dimension: XwText.body, child: CircularProgressIndicator(strokeWidth: 2, color: p.tx3)) : const Icon(Icons.arrow_upward_rounded, size: 22),
            ),
          ),
        ],
      ]);
    final top = widget.top;
    return Container(
      padding: EdgeInsets.fromLTRB(widget.leading == null ? 20 : 6, 6, 6, 6),
      decoration: BoxDecoration(
        color: p.s1,
        borderRadius: BorderRadius.circular(top == null ? XwRadius.pill : XwRadius.card),
        border: widget.run || widget.revising ? Border.all(color: widget.run ? p.run : p.spark, width: 2) : null,
        boxShadow: [BoxShadow(color: p.shadow, offset: const Offset(0, XwShadow.y), blurRadius: XwShadow.blur)],
      ),
      child: top == null ? row : Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.stretch, children: [
        Padding(padding: const EdgeInsets.fromLTRB(4, 4, 4, 8), child: top),
        row,
      ]),
    );
  }
}

/// 带刷新按钮的详情页。底栏独立于滚动正文，倒数时始终能点取消。
class XwRefreshPage extends StatelessWidget {
  const XwRefreshPage({super.key, required this.title, required this.refresh, required this.child, this.footer});
  final Widget? footer;
  final String title;
  final VoidCallback? refresh;
  final Widget child;

  @override
  Widget build(BuildContext context) {
    final p = context.xw;
    return Scaffold(
      backgroundColor: p.bg,
      appBar: AppBar(
        backgroundColor: p.bg,
        foregroundColor: p.tx,
        title: Text(
          title,
          style: xwText(XwText.h, weight: FontWeight.w700, color: p.tx),
        ),
        actions: [IconButton(tooltip: tr('m.board.refresh'), onPressed: refresh, icon: const Icon(Icons.refresh_rounded))],
      ),
      body: SafeArea(
        top: false,
        child: Column(
          children: [
            Expanded(child: child),
            if (footer != null) Padding(padding: const EdgeInsets.symmetric(horizontal: XwSpace.gutter), child: footer),
          ],
        ),
      ),
    );
  }
}

/// 整张卡都能点进下一页。
class XwCardLink extends StatelessWidget {
  const XwCardLink({super.key, required this.destination, required this.child});
  final WidgetBuilder destination;
  final Widget child;

  @override
  Widget build(BuildContext context) => InkWell(
    borderRadius: BorderRadius.circular(XwRadius.card),
    onTap: () => Navigator.of(context).push(MaterialPageRoute<void>(builder: destination)),
    child: XwCard(
      padding: const EdgeInsets.all(XwSpace.gap),
      child: Row(children: [
        Expanded(child: child),
        Icon(Icons.chevron_right_rounded, color: context.xw.tx3),
      ]),
    ),
  );
}

Widget xwLoading(BuildContext context) => Center(child: CircularProgressIndicator(color: context.xw.run));

Widget xwSelectableText(BuildContext context, String text) => SelectableText(text, style: xwText(XwText.sub, color: context.xw.tx));
