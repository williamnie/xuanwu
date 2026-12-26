import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../contract/app_contract.dart';
import '../../data/hub_client.dart';
import '../../design/markdown.dart';
import '../../design/theme.dart';
import '../../design/tokens.g.dart';
import '../../design/widgets.dart';
import '../../l10n/l10n.dart';
import '../../state/issue_state.dart';
import '../thread/countdown_strip.dart';

String _label(IssueStatus status) => tr('m.board.${wireName(status)}');

String _subtitle(AppIssue one, {bool detail = false}) => [
  if (detail) _label(one.status) else '#${one.id}',
  one.project,
  one.machine,
  if (one.then != null) tr('m.board.${one.then}'),
  if (!detail && one.status == IssueStatus.cancelled) _label(one.status),
].join(' · ');

class IssueBoard extends ConsumerWidget {
  const IssueBoard({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final list = ref.watch(issueListProvider);
    ref.watch(boardRefreshProvider);
    return _Page(
      title: tr('m.board.title'),
      refresh: () => ref.invalidate(issueListProvider),
      child: list.when(
        loading: () => _loading(context),
        error: (e, _) => _message(context, userFacingError(e)),
        data: (value) {
          if (value == null) return _message(context, tr('m.board.gone'));
          if (value.issues.isEmpty) return _message(context, tr('m.board.empty'));
          final groups = {
            for (final status in IssueStatus.values)
              if (status != IssueStatus.cancelled) status: <AppIssue>[],
          };
          for (final one in value.issues) {
            groups[one.status == IssueStatus.cancelled ? IssueStatus.done : one.status]!.add(one);
          }
          final p = context.xw;
          return ListView(
            padding: const EdgeInsets.symmetric(horizontal: XwSpace.gutter),
            children: [
              for (final group in groups.entries) ...[
                Padding(
                  padding: const EdgeInsets.symmetric(vertical: XwSpace.gap),
                  child: Text(
                    '${_label(group.key)}  ${group.value.length}',
                    style: xwText(
                      XwText.sub,
                      weight: FontWeight.w700,
                      color: switch (group.key) {
                        IssueStatus.needsUser => p.wait,
                        IssueStatus.doing => p.run,
                        _ => p.tx2,
                      },
                    ),
                  ),
                ),
                for (final one in group.value) _Row(one),
              ],
            ],
          );
        },
      ),
    );
  }
}

class _Row extends StatelessWidget {
  const _Row(this.one);
  final AppIssue one;

  @override
  Widget build(BuildContext context) {
    final p = context.xw;
    return Padding(
      padding: const EdgeInsets.only(bottom: 6),
      child: InkWell(
        borderRadius: BorderRadius.circular(XwRadius.card),
        onTap: () => Navigator.of(context).push(MaterialPageRoute<void>(builder: (_) => _Detail(one.id))),
        child: XwCard(
          padding: const EdgeInsets.all(XwSpace.gap),
          child: Row(
            children: [
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                      one.title,
                      style: xwText(XwText.body, color: p.tx, weight: FontWeight.w700),
                      maxLines: 2,
                      overflow: TextOverflow.ellipsis,
                    ),
                    Text(_subtitle(one), style: xwText(XwText.cap, color: p.tx2)),
                    if (one.note.isNotEmpty)
                      Text(
                        one.note,
                        style: xwText(XwText.sub, color: p.tx2),
                        maxLines: 2,
                        overflow: TextOverflow.ellipsis,
                      ),
                  ],
                ),
              ),
              Icon(Icons.chevron_right_rounded, color: p.tx3),
            ],
          ),
        ),
      ),
    );
  }
}

class _Detail extends ConsumerWidget {
  const _Detail(this.id);
  final int id;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final detail = ref.watch(issueDetailProvider(id));
    final action = ref.watch(issueMoveProvider);
    final p = context.xw;
    return _Page(
      title: '#$id',
      refresh: action.isLoading
          ? null
          : () {
              ref.invalidate(issueMoveProvider);
              ref.invalidate(issueDetailProvider(id));
            },
      child: detail.when(
        skipLoadingOnRefresh: false,
        loading: () => _loading(context),
        error: (e, _) => _message(context, userFacingError(e)),
        data: (data) {
          final one = data.issue;
          final closed = one.status == IssueStatus.done || one.status == IssueStatus.cancelled;
          Widget button(IssueTarget target, String key) => XwButton(
            label: tr('m.board.$key'),
            expand: false,
            variant: target == IssueTarget.queued ? XwButtonVariant.primary : XwButtonVariant.ghost,
            onPressed: action.isLoading || action.hasError
                ? null
                : () async {
                    final moved = await ref.read(issueMoveProvider.notifier).move(data, target);
                    if (moved && context.mounted && ModalRoute.isCurrentOf(context) == true) Navigator.of(context).pop();
                  },
          );
          return ListView(
            padding: const EdgeInsets.all(XwSpace.gutter),
            children: [
              Text(
                one.title,
                style: xwText(XwText.hQueue, weight: FontWeight.w800, color: p.tx),
              ),
              Text(_subtitle(one, detail: true), style: xwText(XwText.sub, color: p.tx2)),
              if (one.note.isNotEmpty) ...[
                const SizedBox(height: XwSpace.gap),
                Text(one.note, style: xwText(XwText.body, color: p.tx)),
              ],
              const SizedBox(height: XwSpace.gap),
              Wrap(
                spacing: 8,
                runSpacing: 8,
                children: [
                  if (!closed && !one.running && one.status != IssueStatus.queued) button(IssueTarget.queued, 'start'),
                  if (one.status != IssueStatus.triage) button(IssueTarget.triage, one.running ? 'stop' : 'back'),
                  if (!closed) button(IssueTarget.cancelled, one.running ? 'stop_cancel' : 'cancel'),
                ],
              ),
              if (action.hasError) _message(context, userFacingError(action.error!)),
              for (final (label, text) in [('body', data.body), ('result', data.result)])
                if (text.isNotEmpty) _section(context, label, XwMarkdown(data: text, fontSize: XwText.body)),
              if (data.commits.isNotEmpty)
                _section(
                  context,
                  'commits',
                  Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      for (final commit in data.commits)
                        SelectableText('${commit.hash}  ${commit.subject}', style: xwText(XwText.sub, color: p.tx)),
                    ],
                  ),
                ),
            ],
          );
        },
      ),
    );
  }

  Widget _section(BuildContext context, String label, Widget child) => Padding(
    padding: const EdgeInsets.only(top: XwSpace.gap),
    child: XwCard(
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Text(
            tr('m.board.$label'),
            style: xwText(XwText.cap, color: context.xw.tx2, weight: FontWeight.w700),
          ),
          const SizedBox(height: 8),
          child,
        ],
      ),
    ),
  );
}

Widget _message(BuildContext context, String text) => Center(
  child: Padding(
    padding: const EdgeInsets.all(XwSpace.gutter),
    child: Text(text, style: xwText(XwText.body, color: context.xw.tx2)),
  ),
);

Widget _loading(BuildContext context) => Center(child: CircularProgressIndicator(color: context.xw.run));

class _Page extends StatelessWidget {
  const _Page({required this.title, required this.refresh, required this.child});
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
            const Padding(
              padding: EdgeInsets.symmetric(horizontal: XwSpace.gutter),
              child: CountdownStrip(),
            ),
          ],
        ),
      ),
    );
  }
}
