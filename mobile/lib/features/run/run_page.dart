import 'package:flutter/material.dart';
import 'package:go_router/go_router.dart';

import '../../design/theme.dart';
import '../../design/tokens.g.dart';
import '../../design/widgets.dart';

/// run 视图：看 code agent 每一步、直接跟它说话（ADR 2.8，设计稿 15、16）。
///
/// M2 实现：
/// - 时间线：GET /api/runs/:id/transcript + SSE 追加；agent 的话原样显示，命令 / 改文件折成一行（等宽字体），点开看输出或 diff；
/// - 停下：POST /api/runs/:id/actions/interrupt；
/// - 发话：运行中先选「等这一步做完 / 打断，现在说」；打断 = interrupt 后 resume(prompt)，空闲时直接 resume(prompt)；
/// - 输入框与发送键用水蓝（XwComposer(run: true)），和跟玄武说话区分。
class RunPage extends StatelessWidget {
  const RunPage({super.key, required this.runId});

  final String runId;

  @override
  Widget build(BuildContext context) {
    final p = context.xw;
    return Scaffold(
      body: SafeArea(
        child: Column(children: [
          Padding(
            padding: const EdgeInsets.fromLTRB(4, 8, 12, 8),
            child: Row(children: [
              TextButton.icon(
                onPressed: () => context.canPop() ? context.pop() : context.go('/'),
                icon: Icon(Icons.chevron_left_rounded, color: p.tx),
                label: Text('玄武', style: xwText(15, weight: FontWeight.w700, color: p.tx)),
              ),
              const Spacer(),
              Text(runId, style: xwText(XwText.cap, color: p.tx3, mono: true)),
            ]),
          ),
          Expanded(
            child: Center(
              child: Padding(
                padding: const EdgeInsets.all(32),
                child: Text('run 视图在 M2 实现', style: xwText(XwText.body, color: p.tx2)),
              ),
            ),
          ),
          Padding(
            padding: const EdgeInsets.fromLTRB(12, 4, 12, 16),
            child: XwComposer(hint: '直接对 code agent 说', run: true, onSubmit: (_) {}),
          ),
        ]),
      ),
    );
  }
}
