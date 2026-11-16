import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../contract/app_contract.dart';
import '../../design/markdown.dart';
import '../../design/theme.dart';
import '../../design/tokens.g.dart';
import '../../state/run_turn_detail_state.dart';

class RunTurnDetailView extends ConsumerStatefulWidget {
  const RunTurnDetailView({
    super.key,
    required this.runId,
    required this.reference,
  });
  final String runId;
  final Json reference;
  @override
  ConsumerState<RunTurnDetailView> createState() => _RunTurnDetailViewState();
}

class _RunTurnDetailViewState extends ConsumerState<RunTurnDetailView> {
  bool open = false;
  @override
  Widget build(BuildContext context) {
    final key = (
      run: widget.runId,
      session: widget.reference['session_id'] as String? ?? '',
      turn: widget.reference['turn_id'] as String? ?? '',
    );
    final detail = open ? ref.watch(runTurnDetailProvider(key)) : null;
    final p = context.xw;
    Widget retry(String message) => Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Text(message, style: xwText(XwText.sub, color: p.tx2)),
        TextButton(
          onPressed: () => ref.invalidate(runTurnDetailProvider(key)),
          child: Text('重试读取', style: xwText(XwText.sub, color: p.run)),
        ),
      ],
    );
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        TextButton(
          onPressed: () => setState(() => open = !open),
          child: Text(
            open ? '收起过程' : '看完整过程',
            style: xwText(XwText.sub, color: p.run),
          ),
        ),
        if (detail != null)
          detail.when(
            loading: () =>
                Text('正在读取完整过程…', style: xwText(XwText.sub, color: p.tx3)),
            error: (_, _) => retry('完整过程现在读不到：请求失败，请重试'),
            data: (value) => value.available
                ? Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      for (final item in value.items)
                        NativeTurnItem(item: item),
                    ],
                  )
                : retry(value.message),
          ),
      ],
    );
  }
}

class NativeTurnItem extends StatelessWidget {
  const NativeTurnItem({super.key, required this.item});
  final Json item;
  @override
  Widget build(BuildContext context) {
    final p = context.xw;
    if (item['type'] == 'agentMessage') {
      return XwMarkdown(data: item['text'] as String? ?? '');
    }
    final command = item['type'] == 'commandExecution';
    final files = item['type'] == 'fileChange';
    final title = command
        ? '${item['command'] ?? '命令'} · 退出码 ${item['exitCode'] ?? '未知'}'
        : files
        ? '文件变更'
        : '${item['type'] ?? '过程记录'}';
    final body = command
        ? '${item['aggregatedOutput'] ?? item['output'] ?? ''}'
        : const JsonEncoder.withIndent('  ')
              .convert(files ? item['changes'] : item);
    return ExpansionTile(
      tilePadding: EdgeInsets.zero,
      title: Text(title, style: xwText(XwText.sub, color: p.tx)),
      children: [
        Align(
          alignment: Alignment.centerLeft,
          child: SelectableText(body, style: xwText(XwText.sub, color: p.tx2)),
        ),
      ],
    );
  }
}
