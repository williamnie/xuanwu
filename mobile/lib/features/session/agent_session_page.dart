import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../contract/agent_session_contract.dart';
import '../../design/theme.dart';
import '../../design/tokens.g.dart';
import '../../design/widgets.dart';
import '../../state/agent_session_state.dart';
import '../../data/hub_client.dart' show HubRequestFailed, userFacingError;

/// 桌面上直接开的 claude / codex 会话，只读（ADR 2.11）。
///
/// 从「会话」卡或推送进来；按轮显示你说的和 agent 的回复，最新一轮在最下面。
/// 不能在这里继续对话，底部给出回到电脑上继续的命令。
class AgentSessionPage extends ConsumerStatefulWidget {
  const AgentSessionPage({super.key, required this.sessionId});
  final String sessionId;
  @override
  ConsumerState<AgentSessionPage> createState() => _AgentSessionPageState();
}

class _AgentSessionPageState extends ConsumerState<AgentSessionPage> {
  bool _copied = false;

  @override
  Widget build(BuildContext context) {
    final p = context.xw;
    final value = ref.watch(agentSessionProvider(widget.sessionId));
    final session = value.asData?.value;
    return Scaffold(
      body: SafeArea(
        child: Column(children: [
          Padding(
            padding: const EdgeInsets.all(XwSpace.gap),
            child: Row(children: [
              TextButton.icon(
                onPressed: () => context.canPop() ? context.pop() : context.go('/'),
                icon: Icon(Icons.chevron_left, color: p.tx),
                label: Text('玄武', style: xwText(XwText.sub, color: p.tx)),
              ),
              Expanded(
                child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                  Text(session?.agent ?? 'agent', style: xwText(XwText.body, weight: FontWeight.w800, color: p.tx)),
                  Text(
                    session == null ? '正在连接…' : [session.project, session.branch, session.machine].where((s) => s.isNotEmpty).join(' · '),
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: xwText(XwText.cap, color: p.tx3),
                  ),
                ]),
              ),
            ]),
          ),
          if (session != null)
            Padding(
              padding: const EdgeInsets.symmetric(horizontal: XwSpace.gutter),
              child: Row(children: [
                Text('● ${session.open ? '会话开着' : '会话已关'} · 最近 ${_time(session.lastActiveAt)} · 只读',
                    style: xwText(XwText.cap, color: p.run)),
              ]),
            ),
          Expanded(
            child: value.when(
              loading: () => const Center(child: XwOrb()),
              error: (error, _) => Center(
                child: Padding(
                  padding: const EdgeInsets.all(XwSpace.gutter),
                  child: Text(_errorText(error), textAlign: TextAlign.center, style: xwText(XwText.sub, color: p.bad)),
                ),
              ),
              // reverse: opens at the newest turn and stays there as turns arrive.
              data: (s) => ListView(
                reverse: true,
                padding: const EdgeInsets.all(XwSpace.gutter),
                children: [
                  for (final turn in s.turns.reversed)
                    Padding(padding: const EdgeInsets.only(bottom: XwSpace.gap), child: _Turn(turn: turn)),
                  if (s.turns.isEmpty)
                    Text('还没有内容', textAlign: TextAlign.center, style: xwText(XwText.sub, color: p.tx3)),
                ],
              ),
            ),
          ),
          if (session != null)
            Padding(
              padding: const EdgeInsets.fromLTRB(XwSpace.gutter, XwSpace.gap, XwSpace.gutter, XwSpace.cardPad),
              child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
                Text('回到电脑上继续', style: xwText(XwText.cap, weight: FontWeight.w700, color: p.tx3)),
                const SizedBox(height: 6),
                Container(
                  padding: const EdgeInsets.only(left: XwSpace.gap),
                  decoration: BoxDecoration(color: p.s2, borderRadius: BorderRadius.circular(XwRadius.tool)),
                  child: Row(children: [
                    Expanded(
                      child: Text(session.resumeCommand, maxLines: 1, overflow: TextOverflow.ellipsis,
                          style: xwText(XwText.cap, mono: true, color: p.tx)),
                    ),
                    IconButton(
                      tooltip: _copied ? '已复制' : '复制',
                      onPressed: () async {
                        await Clipboard.setData(ClipboardData(text: session.resumeCommand));
                        if (mounted) setState(() => _copied = true);
                      },
                      icon: Icon(_copied ? Icons.check : Icons.copy_rounded, color: _copied ? p.run : p.tx2, size: XwSpace.gutter),
                    ),
                  ]),
                ),
              ]),
            ),
        ]),
      ),
    );
  }

  String _errorText(Object error) => error is HubRequestFailed && error.status == 404 ? '这段会话已经不在了（超过 7 天会自动清理）' : userFacingError(error);
}

String _time(String iso) {
  final at = DateTime.tryParse(iso)?.toLocal();
  if (at == null) return '';
  // Always with the date: a session can be days old, and the page must not change with the clock.
  return '${at.month}/${at.day} ${at.hour.toString().padLeft(2, '0')}:${at.minute.toString().padLeft(2, '0')}';
}

class _Turn extends StatelessWidget {
  const _Turn({required this.turn});
  final AgentSessionTurn turn;

  @override
  Widget build(BuildContext context) {
    final p = context.xw;
    return Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
      if (turn.user != null)
        Align(
          alignment: Alignment.centerRight,
          child: XwCard(child: SelectableText(turn.user!, style: xwText(XwText.body, color: p.tx))),
        ),
      if (turn.user != null && turn.assistant != null) const SizedBox(height: XwSpace.gap),
      if (turn.assistant != null) _Reply(text: turn.assistant!),
    ]);
  }
}

/// agent 的回复：普通段落原样显示，``` 代码块用等宽字放在底色块里。
class _Reply extends StatelessWidget {
  const _Reply({required this.text});
  final String text;

  @override
  Widget build(BuildContext context) {
    final p = context.xw;
    final parts = text.split('```');
    final children = <Widget>[];
    for (var i = 0; i < parts.length; i++) {
      final part = parts[i];
      if (i.isOdd) {
        // Drop the language tag on the fence line.
        final newline = part.indexOf('\n');
        final code = (newline >= 0 && !part.substring(0, newline).contains(' ') ? part.substring(newline + 1) : part).trimRight();
        if (code.isEmpty) continue;
        children.add(Container(
          width: double.infinity,
          padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 12),
          decoration: BoxDecoration(color: p.s2, borderRadius: BorderRadius.circular(XwRadius.tool)),
          child: SelectableText(code, style: xwText(XwText.cap, mono: true, color: p.tx)),
        ));
      } else if (part.trim().isNotEmpty) {
        children.add(SelectableText(part.trim(), style: xwText(XwText.say, color: p.tx, height: 1.55)));
      }
    }
    return Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
      for (var i = 0; i < children.length; i++) ...[if (i > 0) const SizedBox(height: 10), children[i]],
    ]);
  }
}
