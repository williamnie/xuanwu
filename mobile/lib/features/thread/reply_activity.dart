import 'package:flutter/material.dart';

import '../../contract/app_contract.dart';
import '../../design/theme.dart';
import '../../design/tokens.g.dart';
import '../../l10n/l10n.dart';

/// 玄武这一回合在做什么：一行摘要（只有一个转圈），调用过的工具默认折叠，点开逐行列出。
/// 与网页对话的执行摘要同一套文案；颜色只用中性色和 good / bad，不用萤火绿或水蓝。
class ReplyActivity extends StatefulWidget {
  const ReplyActivity({super.key, required this.tools, required this.running, this.text = ''});

  final List<ToolActivity> tools;
  final bool running;
  final String text;

  @override
  State<ReplyActivity> createState() => _ReplyActivityState();
}

class _ReplyActivityState extends State<ReplyActivity> {
  bool _open = false;

  @override
  Widget build(BuildContext context) {
    final p = context.xw;
    final tools = widget.tools;
    if (!widget.running && tools.isEmpty) return const SizedBox.shrink();
    final canExpand = tools.isNotEmpty;
    final summary = replyActivitySummary(tools, running: widget.running, text: widget.text);
    final header = ConstrainedBox(
      constraints: const BoxConstraints(minHeight: XwSize.touch),
      child: Row(
        children: [
          SizedBox.square(
            dimension: XwText.sub,
            child: widget.running
                ? CircularProgressIndicator(strokeWidth: 2, color: p.tx3)
                : Icon(Icons.build_outlined, size: XwText.sub, color: p.tx3),
          ),
          const SizedBox(width: XwSpace.gap / 2),
          Expanded(
            child: Text(summary, maxLines: 2, overflow: TextOverflow.ellipsis, style: xwText(XwText.sub, color: p.tx2)),
          ),
          if (canExpand) Icon(_open ? Icons.expand_less_rounded : Icons.expand_more_rounded, color: p.tx3),
        ],
      ),
    );
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Semantics(
          button: canExpand,
          expanded: canExpand ? _open : null,
          liveRegion: widget.running,
          child: canExpand ? InkWell(onTap: () => setState(() => _open = !_open), child: header) : header,
        ),
        if (_open && canExpand)
          Padding(
            padding: const EdgeInsets.only(bottom: XwSpace.gap / 2),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [for (final tool in tools) _ToolRow(tool: tool)],
            ),
          ),
      ],
    );
  }
}

class _ToolRow extends StatelessWidget {
  const _ToolRow({required this.tool});
  final ToolActivity tool;

  @override
  Widget build(BuildContext context) {
    final p = context.xw;
    final error = tool.state == ToolState.error;
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: XwSpace.gap / 7),
      child: Row(
        children: [
          SizedBox.square(
            dimension: XwText.cap,
            child: switch (tool.state) {
              ToolState.running => CircularProgressIndicator(strokeWidth: 1.5, color: p.tx3),
              ToolState.done => Icon(Icons.check_rounded, size: XwText.cap, color: p.good),
              ToolState.error => Icon(Icons.error_outline_rounded, size: XwText.cap, color: p.bad),
            },
          ),
          const SizedBox(width: XwSpace.gap / 2),
          Text(tool.name, style: xwText(XwText.cap, color: error ? p.bad : p.tx2, mono: true)),
          if (tool.label.isNotEmpty) ...[
            const SizedBox(width: XwSpace.gap / 2),
            Expanded(
              child: Text(tool.label, maxLines: 1, overflow: TextOverflow.ellipsis, style: xwText(XwText.cap, color: p.tx3)),
            ),
          ],
        ],
      ),
    );
  }
}

/// 摘要那一行：正在做的事优先，其次是已用了几个工具（与网页 `piChatActivitySummary.js` 同一套文案）。
String replyActivitySummary(List<ToolActivity> tools, {required bool running, String text = ''}) {
  final count = tools.length;
  if (running) {
    final current = tools.lastWhere((t) => t.state == ToolState.running, orElse: () => const ToolActivity(id: '', name: '', label: '', state: ToolState.done));
    if (current.id.isNotEmpty) {
      final calling = tr('m.features.thread.reply_activity.1', {'v': current.label.isNotEmpty ? '${current.name} · ${current.label}' : current.name});
      return count > 1 ? tr('m.features.thread.reply_activity.2', {'calling': calling, 'count': count}) : calling;
    }
    final base = text.trim().isNotEmpty ? tr('m.features.thread.reply_activity.3') : tr('m.features.thread.reply_activity.4');
    return count > 0 ? tr('m.features.thread.reply_activity.5', {'base': base, 'count': count}) : base;
  }
  final errors = tools.where((t) => t.state == ToolState.error).length;
  return errors > 0 ? tr('m.features.thread.reply_activity.6', {'count': count, 'errors': errors}) : tr('m.features.thread.reply_activity.7', {'count': count});
}
