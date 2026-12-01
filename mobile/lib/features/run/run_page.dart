import 'run_turn_detail.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../contract/run_contract.dart';
import '../../design/theme.dart';
import '../../design/tokens.g.dart';
import '../../design/widgets.dart';
import '../../design/markdown.dart';
import '../../state/run_state.dart';
import '../feed/card_view.dart';
import '../../data/hub_client.dart' show userFacingError;
import '../../state/assistant_name.dart';
import '../../l10n/l10n.dart';

class RunPage extends ConsumerStatefulWidget {
  const RunPage({super.key, required this.runId});
  final String runId;
  @override
  ConsumerState<RunPage> createState() => _RunPageState();
}

class _RunPageState extends ConsumerState<RunPage> {
  String? _error;
  bool _busy = false;
  bool _leaving = false;
  final Set<String> _expanded = {};
  Future<void> _do(Future<void> Function() action) async {
    if (_busy) return;
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      await action();
    } catch (error) {
      if (mounted) setState(() => _error = userFacingError(error));
      rethrow;
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _leave() async {
    if (_leaving) return;
    _leaving = true;
    try {
      await ref.read(runActionsProvider(widget.runId)).leave();
    } catch (_) {
      /* Navigation must remain available offline. */
    }
    if (mounted) {
      if (context.canPop()) {
        context.pop();
      } else {
        context.go('/');
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    final p = context.xw;
    final value = ref.watch(runTimelineProvider(widget.runId));
    final timeline = value.asData?.value;
    final actions = ref.watch(runActionsProvider(widget.runId));
    return PopScope(
      canPop: true,
      onPopInvokedWithResult: (didPop, _) {
        if (didPop && !_leaving) {
          ref
              .read(runActionsProvider(widget.runId))
              .leave()
              .catchError((Object _) {});
        }
      },
      child: Scaffold(
        body: SafeArea(
          child: Column(
            children: [
              Padding(
                padding: const EdgeInsets.all(XwSpace.gap),
                child: Row(
                  children: [
                    TextButton.icon(
                      onPressed: _leave,
                      icon: Icon(Icons.chevron_left, color: p.tx),
                      label: Text(ref.watch(assistantNameProvider), style: xwText(XwText.sub, color: p.tx)),
                    ),
                    Expanded(
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Text(
                            timeline?.provider ?? 'agent',
                            style: xwText(
                              XwText.body,
                              weight: FontWeight.w800,
                              color: p.tx,
                            ),
                          ),
                          Text(
                            timeline?.title ?? tr('m.features.run.run_page.1'),
                            maxLines: 1,
                            overflow: TextOverflow.ellipsis,
                            style: xwText(XwText.cap, color: p.tx3),
                          ),
                        ],
                      ),
                    ),
                    if (timeline?.closed != true)
                      IconButton(
                        tooltip: tr('m.features.run.run_page.2'),
                        onPressed: _busy || timeline?.active != true
                            ? null
                            : () async {
                                try {
                                  await _do(actions.stop);
                                } catch (_) {}
                              },
                        icon: Icon(Icons.stop_rounded, color: p.tx),
                      ),
                  ],
                ),
              ),
              if (timeline != null)
                Padding(
                  padding: const EdgeInsets.symmetric(
                    horizontal: XwSpace.gutter,
                  ),
                  child: Row(
                    children: [
                      Text(
                        timeline.closed
                            ? tr('m.features.run.run_page.3')
                            : timeline.active
                            ? tr('m.features.run.run_page.4')
                            : tr('m.features.run.run_page.5'),
                        style: xwText(XwText.cap, color: p.run),
                      ),
                    ],
                  ),
                ),
              Expanded(
                child: value.when(
                  loading: () => const Center(child: XwOrb()),
                  error: (error, _) => Center(
                    child: Text(
                      userFacingError(error),
                      style: xwText(XwText.sub, color: p.bad),
                    ),
                  ),
                  data: (run) => ListView(
                    padding: const EdgeInsets.all(XwSpace.gutter),
                    children: [
                      for (final card in run.approvals)
                        Padding(
                          padding: const EdgeInsets.only(bottom: XwSpace.gap),
                          child: AbsorbPointer(
                            absorbing: _busy,
                            child: CardView(
                              card: card,
                              onDecision: (card, action, {choiceId}) async {
                                try {
                                  await _do(
                                    () =>
                                        actions.approve(card, action.decision),
                                  );
                                } catch (_) {}
                              },
                            ),
                          ),
                        ),
                      for (final entry in run.entries)
                        Padding(
                          padding: const EdgeInsets.only(bottom: XwSpace.gap),
                          child: _entry(entry, actions),
                        ),
                    ],
                  ),
                ),
              ),
              if (_error != null)
                Padding(
                  padding: const EdgeInsets.symmetric(
                    horizontal: XwSpace.gutter,
                  ),
                  child: Text(_error!, style: xwText(XwText.cap, color: p.bad)),
                ),
              Padding(
                padding: const EdgeInsets.fromLTRB(
                  XwSpace.gutter,
                  XwSpace.gap,
                  XwSpace.gutter,
                  XwSpace.cardPad,
                ),
                child: Column(
                  children: [
                    XwComposer(
                      run: true,
                      hint: timeline?.closed == true
                          ? tr('m.features.run.run_page.6')
                          : tr('m.features.run.run_page.7', {'v': timeline?.provider ?? 'agent'}),
                      onSubmit: (text) async {
                        if (timeline?.closed == true) {
                          await _do(() => actions.continueWork(text));
                          await _leave();
                          return;
                        }
                        var mode = 'after_step';
                        if (timeline?.active == true) {
                          final choice = await showModalBottomSheet<String>(
                            context: context,
                            backgroundColor: p.s1,
                            barrierColor: p.scrim,
                            builder: (context) => SafeArea(
                              child: Padding(
                                padding: const EdgeInsets.all(XwSpace.cardPad),
                                child: Column(
                                  mainAxisSize: MainAxisSize.min,
                                  children: [
                                    Text(
                                      tr('m.features.run.run_page.8'),
                                      style: xwText(XwText.sub, color: p.tx2),
                                    ),
                                    const SizedBox(height: XwSpace.gap),
                                    Row(
                                      children: [
                                        XwButton(
                                          label: tr('m.features.run.run_page.9'),
                                          onPressed: () => Navigator.pop(
                                            context,
                                            'after_step',
                                          ),
                                        ),
                                        const SizedBox(width: XwSpace.gap),
                                        XwButton(
                                          label: tr('m.features.run.run_page.10'),
                                          variant: XwButtonVariant.run,
                                          onPressed: () => Navigator.pop(
                                            context,
                                            'interrupt',
                                          ),
                                        ),
                                      ],
                                    ),
                                  ],
                                ),
                              ),
                            ),
                          );
                          if (choice == null) throw StateError('cancelled');
                          mode = choice;
                        }
                        await _do(() => actions.say(text, mode));
                      },
                    ),
                    const SizedBox(height: XwSpace.gap),
                    Text(
                      timeline?.closed == true
                          ? tr('m.features.run.run_page.11', {'v': ref.watch(assistantNameProvider)})
                          : tr('m.features.run.run_page.12', {'v': timeline?.provider ?? 'agent', 'v2': ref.watch(assistantNameProvider)}),
                      style: xwText(XwText.cap, color: p.tx3),
                    ),
                  ],
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }

  Widget _entry(RunEntry entry, RunActions actions) {
    final p = context.xw;
    if (entry.kind == 'agent') {
      return Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
        XwMarkdown(data: entry.text),
        if (entry.turnSummary?['available'] == true) RunTurnDetailView(key: ValueKey('${widget.runId}:${entry.id}'), runId: widget.runId, reference: entry.turnSummary!),
      ]);
    }
    if (entry.kind == 'system') {
      return Center(
        child: Text(
          entry.text,
          style: xwText(
            XwText.cap,
            color: entry.state == 'failed' ? p.bad : p.tx3,
          ),
        ),
      );
    }
    if (entry.kind == 'user') {
      return Align(
        alignment: Alignment.centerRight,
        child: XwCard(
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Text(entry.text, style: xwText(XwText.body, color: p.tx)),
              if (entry.retractable)
                TextButton(
                  onPressed: _busy
                      ? null
                      : () async {
                          try {
                            await _do(() => actions.retract(entry.id));
                          } catch (_) {}
                        },
                  child: Text(tr('m.features.run.run_page.13'), style: xwText(XwText.sub, color: p.run)),
                ),
            ],
          ),
        ),
      );
    }
    final open = _expanded.contains(entry.id);
    return InkWell(
      onTap: () => setState(() {
        if (open) {
          _expanded.remove(entry.id);
        } else {
          _expanded.add(entry.id);
        }
      }),
      borderRadius: BorderRadius.circular(XwRadius.card),
      child: Container(
        constraints: const BoxConstraints(minHeight: XwSize.touch),
        padding: const EdgeInsets.symmetric(
          horizontal: XwSpace.gap,
          vertical: XwSpace.gap / 2,
        ),
        decoration: BoxDecoration(
          color: p.s1,
          borderRadius: BorderRadius.circular(XwRadius.tool),
          border: entry.state == 'running' ? Border.all(color: p.run) : null,
        ),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Row(
              children: [
                Icon(
                  entry.kind == 'file'
                      ? Icons.description_outlined
                      : Icons.terminal,
                  color: p.tx3,
                  size: XwSpace.gutter,
                ),
                const SizedBox(width: XwSpace.gap),
                Expanded(
                  child: Text(
                    entry.kind == 'file'
                        ? entry.text.split('/').last
                        : entry.text,
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: xwText(XwText.sub, color: p.tx, mono: true),
                  ),
                ),
                const SizedBox(width: XwSpace.gap),
                Flexible(
                  child: Text(
                    entry.summary ?? (entry.state == 'running' ? tr('m.features.run.run_page.14') : tr('m.features.run.run_page.15')),
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: xwText(
                      XwText.cap,
                      mono: true,
                      color: entry.state == 'running'
                          ? p.run
                          : entry.state == 'failed'
                          ? p.bad
                          : p.good,
                    ),
                  ),
                ),
              ],
            ),
            if (open) ...[
              const SizedBox(height: XwSpace.gap),
              SelectableText(
                '${entry.text}\n${entry.summary ?? ''}\n\n${entry.detail ?? ''}',
                style: xwText(XwText.cap, mono: true, color: p.tx2),
              ),
            ],
          ],
        ),
      ),
    );
  }
}
