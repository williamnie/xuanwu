import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../contract/agent_session_contract.dart';
import '../../contract/app_contract.dart';
import '../../data/hub_client.dart' show userFacingError;
import '../../design/theme.dart';
import '../../design/tokens.g.dart';
import '../../design/widgets.dart';
import '../../l10n/l10n.dart';
import '../../state/agent_session_state.dart';
import '../../state/feed_state.dart';
import '../../state/thread_state.dart';
import '../feed/session_card.dart' show sessionRelativeTime;

enum _SessionViewMode { recent, byProject }

/// 顶栏终端入口打开的独立「电脑上的会话」页：
/// 默认不占主信息流，离桌需要查看或续聊 code agent 会话时再进入。
class AgentSessionsPage extends ConsumerStatefulWidget {
  const AgentSessionsPage({super.key});

  @override
  ConsumerState<AgentSessionsPage> createState() => _AgentSessionsPageState();
}

class _AgentSessionsPageState extends ConsumerState<AgentSessionsPage> {
  _SessionViewMode _mode = _SessionViewMode.recent;
  final _expandedProjects = <String>{};
  bool _initializedExpansion = false;

  Future<void> _refresh() async {
    ref.invalidate(recentAgentSessionsProvider);
    try {
      await ref.read(recentAgentSessionsProvider.future);
    } catch (_) {
      // 错误状态由 build 里的 AsyncValue 展示。
    }
  }

  /// 兼容尚未升级的 hub：若列表接口返回空，回退合并 feed 里的会话卡。
  List<AgentSessionSummary> _mergeFallback(List<AgentSessionSummary> remote) {
    if (remote.isNotEmpty) return remote;
    final feed = ref.watch(feedControllerProvider);
    return [
      for (final item in feed.items)
        if (item is CardItem && item.card.isAgentSession)
          AgentSessionSummary(
            id: item.card.subject.id,
            agent: item.card.fact('AI', key: 'agent') ?? item.card.subject.id.split(':').first,
            project: item.card.sessionProject ?? '',
            branch: '',
            machine: '',
            title: item.card.headline,
            summary: item.card.body,
            open: true,
            asking: item.card.kind == CardKind.decide,
            lastActiveAt: item.card.updatedAt,
          ),
    ];
  }

  @override
  Widget build(BuildContext context) {
    final p = context.xw;
    final now = ref.watch(sessionCardClockProvider)();
    final asyncList = ref.watch(recentAgentSessionsProvider);

    return Scaffold(
      backgroundColor: p.bg,
      appBar: AppBar(
        backgroundColor: p.bg,
        surfaceTintColor: Colors.transparent,
        elevation: 0,
        leading: IconButton(
          icon: Icon(Icons.arrow_back_rounded, color: p.tx),
          onPressed: () => context.pop(),
        ),
        title: Text(
          tr('m.v04.sessions.title'),
          style: xwText(XwText.h, color: p.tx, weight: FontWeight.w700),
        ),
        actions: [
          Padding(
            padding: const EdgeInsets.only(right: XwSpace.gutter),
            child: _ModeToggle(
              mode: _mode,
              onChanged: (next) => setState(() => _mode = next),
            ),
          ),
        ],
      ),
      body: SafeArea(
        top: false,
        child: asyncList.when(
          loading: () => Center(
            child: CircularProgressIndicator(color: p.run),
          ),
          error: (error, _) => Center(
            child: Padding(
              padding: const EdgeInsets.all(XwSpace.gutter),
              child: Column(
                mainAxisSize: MainAxisSize.min,
                children: [
                  Text(
                    tr('m.v04.sessions.load_failed', {'v': userFacingError(error)}),
                    textAlign: TextAlign.center,
                    style: xwText(XwText.sub, color: p.bad),
                  ),
                  const SizedBox(height: XwSpace.gap),
                  XwButton(
                    label: tr('m.common.retry'),
                    expand: false,
                    onPressed: _refresh,
                  ),
                ],
              ),
            ),
          ),
          data: (remote) {
            final sessions = _mergeFallback(remote);
            if (sessions.isEmpty) {
              return RefreshIndicator(
                color: p.run,
                onRefresh: _refresh,
                child: ListView(
                  physics: const AlwaysScrollableScrollPhysics(),
                  children: [
                    SizedBox(height: MediaQuery.of(context).size.height * 0.28),
                    Icon(Icons.terminal_rounded, size: 36, color: p.tx3),
                    const SizedBox(height: XwSpace.gap),
                    Text(
                      tr('m.v04.sessions.empty'),
                      textAlign: TextAlign.center,
                      style: xwText(XwText.sub, color: p.tx3),
                    ),
                  ],
                ),
              );
            }

            final asking = [for (final s in sessions) if (s.asking) s];
            final others = [for (final s in sessions) if (!s.asking) s];

            return RefreshIndicator(
              color: p.run,
              onRefresh: _refresh,
              child: ListView(
                padding: const EdgeInsets.fromLTRB(
                  XwSpace.gutter,
                  XwSpace.gap / 2,
                  XwSpace.gutter,
                  XwSpace.gutter,
                ),
                children: [
                  if (asking.isNotEmpty) ...[
                    _SectionLabel(tr('m.v04.sessions.asking_section')),
                    const SizedBox(height: 8),
                    for (final s in asking) ...[
                      _SessionRowCard(session: s, now: now),
                      const SizedBox(height: XwSpace.gap / 2),
                    ],
                    if (others.isNotEmpty) const SizedBox(height: XwSpace.gap),
                  ],
                  if (others.isNotEmpty) ...[
                    _SectionLabel(tr('m.v04.sessions.recent_section')),
                    const SizedBox(height: 8),
                    if (_mode == _SessionViewMode.recent)
                      for (final s in others) ...[
                        _SessionRowCard(session: s, now: now),
                        const SizedBox(height: XwSpace.gap / 2),
                      ]
                    else
                      ..._buildProjectGroups(others, now),
                  ],
                ],
              ),
            );
          },
        ),
      ),
    );
  }

  List<Widget> _buildProjectGroups(List<AgentSessionSummary> sessions, DateTime now) {
    final byProject = <String, List<AgentSessionSummary>>{};
    for (final s in sessions) {
      final key = s.project.isEmpty ? tr('m.v04.sessions.no_project') : s.project;
      byProject.putIfAbsent(key, () => []).add(s);
    }
    if (!_initializedExpansion && byProject.isNotEmpty) {
      _initializedExpansion = true;
      _expandedProjects.add(byProject.keys.first);
    }
    return [
      for (final entry in byProject.entries) ...[
        _ProjectGroupCard(
          project: entry.key,
          sessions: entry.value,
          expanded: _expandedProjects.contains(entry.key),
          now: now,
          onToggle: () => setState(() {
            if (!_expandedProjects.remove(entry.key)) {
              _expandedProjects.add(entry.key);
            }
          }),
        ),
        const SizedBox(height: XwSpace.gap / 2),
      ],
    ];
  }
}

class _SectionLabel extends StatelessWidget {
  const _SectionLabel(this.text);
  final String text;

  @override
  Widget build(BuildContext context) => Text(
    text,
    style: xwText(XwText.cap, color: context.xw.tx3, weight: FontWeight.w700),
  );
}

class _ModeToggle extends StatelessWidget {
  const _ModeToggle({required this.mode, required this.onChanged});
  final _SessionViewMode mode;
  final ValueChanged<_SessionViewMode> onChanged;

  @override
  Widget build(BuildContext context) {
    final p = context.xw;
    Widget chip(_SessionViewMode value, String label) {
      final selected = mode == value;
      return InkWell(
        borderRadius: BorderRadius.circular(XwRadius.pill),
        onTap: () => onChanged(value),
        child: Container(
          padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 6),
          decoration: BoxDecoration(
            color: selected ? p.tx : Colors.transparent,
            borderRadius: BorderRadius.circular(XwRadius.pill),
          ),
          child: Text(
            label,
            style: xwText(
              XwText.cap,
              color: selected ? p.bg : p.tx2,
              weight: FontWeight.w600,
            ),
          ),
        ),
      );
    }

    return Container(
      padding: const EdgeInsets.all(2),
      decoration: BoxDecoration(
        color: p.s1,
        borderRadius: BorderRadius.circular(XwRadius.pill),
      ),
      child: Row(
        mainAxisSize: MainAxisSize.min,
        children: [
          chip(_SessionViewMode.recent, tr('m.v04.sessions.by_time')),
          chip(_SessionViewMode.byProject, tr('m.v04.sessions.by_project')),
        ],
      ),
    );
  }
}

class _SessionRowCard extends StatelessWidget {
  const _SessionRowCard({required this.session, required this.now});
  final AgentSessionSummary session;
  final DateTime now;

  @override
  Widget build(BuildContext context) {
    final p = context.xw;
    final meta = [
      if (session.project.isNotEmpty) session.project,
      if (session.machine.isNotEmpty) session.machine,
      session.agent,
      sessionRelativeTime(session.lastActiveAtTime, now),
    ].join(' · ');
    final path = '/session/${Uri.encodeComponent(session.subjectKey ?? session.id)}';

    return XwCard(
      padding: const EdgeInsets.symmetric(horizontal: XwSpace.cardPad, vertical: 12),
      child: InkWell(
        onTap: () => context.push(session.asking ? '$path?reply=1' : path),
        child: Row(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Padding(
              padding: const EdgeInsets.only(top: 2),
              child: Icon(
                session.asking ? Icons.help_outline_rounded : Icons.terminal_rounded,
                size: 18,
                color: session.asking ? p.wait : p.run,
              ),
            ),
            const SizedBox(width: 10),
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Row(
                    children: [
                      Expanded(
                        child: Text(
                          session.title.isEmpty ? session.agent : session.title,
                          maxLines: 2,
                          overflow: TextOverflow.ellipsis,
                          style: xwText(XwText.sub, color: p.tx, weight: FontWeight.w600),
                        ),
                      ),
                      if (session.asking) ...[
                        const SizedBox(width: 8),
                        Text(
                          tr('m.v04.sessions.asking_tag'),
                          style: xwText(XwText.cap, color: p.wait, weight: FontWeight.w700),
                        ),
                      ],
                    ],
                  ),
                  const SizedBox(height: 2),
                  Text(
                    meta,
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: xwText(XwText.cap, color: p.tx3),
                  ),
                  if (session.summary case final summary? when summary.isNotEmpty) ...[
                    const SizedBox(height: 4),
                    Text(
                      summary,
                      maxLines: 2,
                      overflow: TextOverflow.ellipsis,
                      style: xwText(XwText.cap, color: p.tx2),
                    ),
                  ],
                ],
              ),
            ),
            const SizedBox(width: 6),
            Icon(Icons.chevron_right_rounded, size: XwText.h, color: p.tx3),
          ],
        ),
      ),
    );
  }
}

class _ProjectGroupCard extends StatelessWidget {
  const _ProjectGroupCard({
    required this.project,
    required this.sessions,
    required this.expanded,
    required this.now,
    required this.onToggle,
  });

  final String project;
  final List<AgentSessionSummary> sessions;
  final bool expanded;
  final DateTime now;
  final VoidCallback onToggle;

  @override
  Widget build(BuildContext context) {
    final p = context.xw;
    final showMachine = sessions.map((session) => session.machine).toSet().length > 1;
    return XwCard(
      padding: const EdgeInsets.symmetric(horizontal: XwSpace.cardPad, vertical: XwSpace.gap / 2),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          InkWell(
            onTap: onToggle,
            child: ConstrainedBox(
              constraints: const BoxConstraints(minHeight: XwSize.touch),
              child: Row(
                children: [
                  Icon(Icons.terminal_rounded, size: 18, color: p.run),
                  const SizedBox(width: 10),
                  Expanded(
                    child: Text(
                      project,
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: xwText(XwText.sub, color: p.tx, weight: FontWeight.w600),
                    ),
                  ),
                  const SizedBox(width: 8),
                  Text(
                    tr('m.v04.sessions.count', {'n': sessions.length}),
                    style: xwText(XwText.cap, color: p.tx3),
                  ),
                  Icon(
                    expanded ? Icons.expand_less_rounded : Icons.expand_more_rounded,
                    color: p.tx3,
                  ),
                ],
              ),
            ),
          ),
          if (expanded)
            for (final s in sessions)
              InkWell(
                onTap: () => context.push('/session/${Uri.encodeComponent(s.subjectKey ?? s.id)}'),
                child: ConstrainedBox(
                  constraints: const BoxConstraints(minHeight: XwSize.touch),
                  child: Row(
                    children: [
                      Expanded(
                        child: Column(
                          crossAxisAlignment: CrossAxisAlignment.start,
                          mainAxisSize: MainAxisSize.min,
                          children: [
                            Text(
                              s.title.isEmpty ? s.agent : s.title,
                              maxLines: 2,
                              overflow: TextOverflow.ellipsis,
                              style: xwText(XwText.sub, color: p.tx),
                            ),
                            if (showMachine && s.machine.isNotEmpty)
                              Text(s.machine, maxLines: 1, overflow: TextOverflow.ellipsis,
                                style: xwText(XwText.cap, color: p.tx3)),
                            if (s.summary case final summary? when summary.isNotEmpty)
                              Text(
                                summary,
                                maxLines: 1,
                                overflow: TextOverflow.ellipsis,
                                style: xwText(XwText.cap, color: p.tx3),
                              ),
                          ],
                        ),
                      ),
                      const SizedBox(width: 8),
                      Text(
                        sessionRelativeTime(s.lastActiveAtTime, now),
                        style: xwText(XwText.cap, color: p.tx3),
                      ),
                      Icon(Icons.chevron_right_rounded, size: XwText.h, color: p.tx3),
                    ],
                  ),
                ),
              ),
        ],
      ),
    );
  }
}
