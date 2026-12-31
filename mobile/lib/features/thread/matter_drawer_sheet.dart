import 'package:flutter/material.dart';
import 'package:go_router/go_router.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../contract/app_contract.dart';
import '../../data/hub_client.dart';
import '../../data/s6_subject_repository.dart';
import '../../design/theme.dart';
import '../../design/tokens.g.dart';
import '../../design/widgets.dart';
import '../../l10n/l10n.dart';
import '../../state/matter_state.dart';
import '../../state/issue_state.dart';
import '../../state/s6_subject_state.dart';
import '../../state/thread_state.dart';
import '../../state/todo_state.dart';
import '../feed/card_view.dart';
import '../feed/swipe_card.dart';
import 's6_subject_sheets.dart';
import 'thread_controls.dart';
import 'thread_dock.dart';
import 'todo_sheet.dart';

enum MatterDrawerTab { waiting, checking, running, waitingOthers, done }

/// 0-Tab 单流顶栏点击「待定 N」或清单图标拉起的事项抽屉。
/// 使用 DraggableScrollableSheet + enableDrag，顶部手柄或内容滑到顶继续下滑均可直接顺滑关闭。
Future<String?> showMatterDrawerSheet(
  BuildContext context,
  WidgetRef ref, {
  required ThreadController model,
  required ValueChanged<AppCard> onEditCard,
  required ValueChanged<AppCard> onAskCard,
  MatterDrawerTab initialTab = MatterDrawerTab.waiting,
}) {
  ref.read(matterListControllerProvider.notifier).refresh();
  if (model.feed.status.subjectsVersion != null) {
    ref.invalidate(unknownActionsProvider);
    ref.invalidate(sessionCorrectionsProvider);
  }
  final p = context.xw;
  return showModalBottomSheet<String>(
    context: context,
    useSafeArea: true,
    isScrollControlled: true,
    enableDrag: true,
    backgroundColor: Colors.transparent,
    barrierColor: p.scrim,
    builder: (sheetContext) => _MatterDrawerContainer(
      model: model,
      initialTab: initialTab,
      onEditCard: (card) {
        Navigator.pop(sheetContext);
        onEditCard(card);
      },
      onAskCard: (card) {
        Navigator.pop(sheetContext);
        onAskCard(card);
      },
      onFocusCard: (cardId) => Navigator.pop(sheetContext, cardId),
    ),
  );
}

class _MatterDrawerContainer extends ConsumerStatefulWidget {
  const _MatterDrawerContainer({
    required this.model,
    required this.initialTab,
    required this.onEditCard,
    required this.onAskCard,
    required this.onFocusCard,
  });

  final ThreadController model;
  final MatterDrawerTab initialTab;
  final ValueChanged<AppCard> onEditCard;
  final ValueChanged<AppCard> onAskCard;
  final ValueChanged<String> onFocusCard;

  @override
  ConsumerState<_MatterDrawerContainer> createState() => _MatterDrawerContainerState();
}

class _MatterDrawerContainerState extends ConsumerState<_MatterDrawerContainer> {
  final _sheetController = DraggableScrollableController();
  late MatterDrawerTab _tab = widget.initialTab;
  bool _swipeMode = false;
  int _swipeIndex = 0;
  bool _closing = false;

  @override
  void initState() {
    super.initState();
    _sheetController.addListener(_handleExtent);
  }

  void _handleExtent() {
    if (_closing || !_sheetController.isAttached) return;
    if (_sheetController.size <= 0.36) {
      _closing = true;
      Navigator.maybePop(context);
    }
  }

  @override
  void dispose() {
    _sheetController.removeListener(_handleExtent);
    _sheetController.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final p = context.xw;
    final matterState = ref.watch(matterListControllerProvider);
    final hasSubjects = widget.model.feed.status.subjectsVersion != null;
    final waitingIssues = !hasSubjects
        ? 0
        : ref.watch(issueListProvider).value?.issues.where((issue) => issue.status == IssueStatus.needsUser).length ?? 0;
    final unknownRows = hasSubjects ? (ref.watch(unknownActionsProvider).value ?? const <UnknownActionRow>[]) : const <UnknownActionRow>[];
    final openUnknownCount = unknownRows.where((row) => row.disposition == UnknownActionDisposition.open).length;
    final sessionCorrections = hasSubjects ? (ref.watch(sessionCorrectionsProvider).value ?? const <SessionCorrectionRow>[]) : const <SessionCorrectionRow>[];
    return DraggableScrollableSheet(
      controller: _sheetController,
      initialChildSize: 0.86,
      minChildSize: 0.30,
      maxChildSize: 0.94,
      expand: false,
      snap: true,
      snapSizes: const [0.86],
      builder: (context, scrollController) => Material(
        color: p.bg,
        shape: const RoundedRectangleBorder(
          borderRadius: BorderRadius.vertical(top: Radius.circular(XwRadius.sheet)),
        ),
        clipBehavior: Clip.antiAlias,
        child: ListenableBuilder(
          listenable: widget.model,
          builder: (context, _) {
            final waitingCards = widget.model.decisions;
            final runningCards = [
              for (final item in widget.model.feed.items.whereType<CardItem>())
                if (item.card.kind == CardKind.running) item.card,
            ];
            final waitingOthersMatters = matterState.matters.where((m) => m.status == 'waiting_others').toList();
            final openMatters = matterState.matters.where((m) => m.status == 'open' || m.status == 'waiting_user').toList();
            final closedMatters = matterState.matters.where((m) => m.isClosed).toList();
            final deliveredCards = [
              for (final item in widget.model.feed.items.whereType<CardItem>())
                if (item.card.kind == CardKind.delivered) item.card,
            ];

            final counts = {
              MatterDrawerTab.waiting: widget.model.waiting,
              MatterDrawerTab.checking: openUnknownCount,
              MatterDrawerTab.running: runningCards.length + openMatters.length,
              MatterDrawerTab.waitingOthers: waitingOthersMatters.length,
              MatterDrawerTab.done: closedMatters.length + deliveredCards.length + sessionCorrections.length,
            };

            return Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                // 顶部手柄 + 标题栏（按住直接向下滑动即可关闭）
                GestureDetector(
                  behavior: HitTestBehavior.opaque,
                  onVerticalDragUpdate: (details) {
                    if (!_sheetController.isAttached) return;
                    final h = MediaQuery.sizeOf(context).height;
                    final next = (_sheetController.size - details.delta.dy / h).clamp(0.25, 0.94);
                    _sheetController.jumpTo(next);
                  },
                  onVerticalDragEnd: (details) {
                    if (!_sheetController.isAttached || _closing) return;
                    if ((details.primaryVelocity ?? 0) > 450 || _sheetController.size < 0.56) {
                      _closing = true;
                      Navigator.maybePop(context);
                    } else {
                      _sheetController.animateTo(
                        0.86,
                        duration: const Duration(milliseconds: 220),
                        curve: Curves.easeOutCubic,
                      );
                    }
                  },
                  child: Column(
                    children: [
                      const SizedBox(height: 10),
                      Container(
                        width: 40,
                        height: 5,
                        decoration: BoxDecoration(
                          color: p.s3,
                          borderRadius: BorderRadius.circular(XwRadius.pill),
                        ),
                      ),
                      Padding(
                        padding: const EdgeInsets.fromLTRB(XwSpace.cardPad, 10, 8, 8),
                        child: Row(
                          children: [
                            Text(tr('m.v04.drawer.title'), style: xwText(XwText.hQueue, weight: FontWeight.w800, color: p.tx)),
                            const Spacer(),
                            if (_tab == MatterDrawerTab.waiting && waitingCards.isNotEmpty)
                              ThreadAction(
                                _swipeMode ? tr('m.v04.drawer.list_mode') : tr('m.v04.drawer.swipe_mode'),
                                () => setState(() {
                                  _swipeMode = !_swipeMode;
                                  _swipeIndex = 0;
                                }),
                                pill: true,
                                color: _swipeMode ? p.accentInk : p.tx2,
                              ),
                            if (matterState.supported && ref.watch(todoApiProvider) != null)
                              IconButton(
                                tooltip: tr('m.features.thread.thread_screen.18'),
                                onPressed: () async {
                                  final cardId = await showTodoSheet(context, ref);
                                  if (cardId != null && context.mounted) widget.onFocusCard(cardId);
                                },
                                icon: Icon(Icons.checklist_rounded, color: p.tx2),
                              ),
                            IconButton(
                              tooltip: tr('m.v04.drawer.close'),
                              onPressed: () => Navigator.maybePop(context),
                              icon: Icon(Icons.close_rounded, color: p.tx2),
                            ),
                          ],
                        ),
                      ),
                    ],
                  ),
                ),
                // 四段筛选胶囊
                SingleChildScrollView(
                  scrollDirection: Axis.horizontal,
                  padding: const EdgeInsets.fromLTRB(XwSpace.cardPad, 0, XwSpace.cardPad, 10),
                  child: Row(
                    children: [
                      _segPill(p, MatterDrawerTab.waiting, tr('m.v04.drawer.seg_waiting'), counts[MatterDrawerTab.waiting]!),
                      const SizedBox(width: 8),
                      if (unknownRows.isNotEmpty || _tab == MatterDrawerTab.checking) ...[
                        _segPill(p, MatterDrawerTab.checking, tr('m.s6.unknown_tab'), counts[MatterDrawerTab.checking]!),
                        const SizedBox(width: 8),
                      ],
                      _segPill(p, MatterDrawerTab.running, tr('m.v04.drawer.seg_running'), counts[MatterDrawerTab.running]!),
                      const SizedBox(width: 8),
                      if (matterState.supported) ...[
                        _segPill(p, MatterDrawerTab.waitingOthers, tr('m.v04.drawer.seg_others'), counts[MatterDrawerTab.waitingOthers]!),
                        const SizedBox(width: 8),
                      ],
                      _segPill(p, MatterDrawerTab.done, tr('m.v04.drawer.seg_done'), counts[MatterDrawerTab.done]!),
                    ],
                  ),
                ),
                Divider(height: 1, color: p.s2),
                // 内容区（与 DraggableScrollableSheet 共享 scrollController，滚到顶继续下滑即可关闭）
                Expanded(
                  child: _buildBody(
                    context,
                    scrollController,
                    waitingCards: waitingCards,
                    waitingIssues: waitingIssues,
                    unknownRows: unknownRows,
                    runningCards: runningCards,
                    openMatters: openMatters,
                    waitingOthersMatters: waitingOthersMatters,
                    closedMatters: closedMatters,
                    deliveredCards: deliveredCards,
                    sessionCorrections: sessionCorrections,
                  ),
                ),
              ],
            );
          },
        ),
      ),
    );
  }

  Widget _segPill(XwPalette p, MatterDrawerTab tab, String label, int count) {
    final active = _tab == tab;
    return Semantics(
      button: true,
      selected: active,
      child: InkWell(
        onTap: () => setState(() {
          _tab = tab;
          _swipeIndex = 0;
        }),
        borderRadius: BorderRadius.circular(XwRadius.pill),
        child: Container(
          height: 36,
          padding: const EdgeInsets.symmetric(horizontal: 14),
          decoration: BoxDecoration(
            color: active ? p.tx : p.s1,
            borderRadius: BorderRadius.circular(XwRadius.pill),
          ),
          alignment: Alignment.center,
          child: Text(
            count > 0 ? '$label $count' : label,
            style: xwText(XwText.sub, weight: FontWeight.w600, color: active ? p.bg : p.tx2, height: 1.2),
          ),
        ),
      ),
    );
  }

  Widget _buildBody(
    BuildContext context,
    ScrollController scrollController, {
    required List<AppCard> waitingCards,
    required int waitingIssues,
    required List<UnknownActionRow> unknownRows,
    required List<AppCard> runningCards,
    required List<AppMatterSummary> openMatters,
    required List<AppMatterSummary> waitingOthersMatters,
    required List<AppMatterSummary> closedMatters,
    required List<AppCard> deliveredCards,
    required List<SessionCorrectionRow> sessionCorrections,
  }) {
    final p = context.xw;
    Widget empty(String text) => ListView(
          controller: scrollController,
          padding: const EdgeInsets.symmetric(horizontal: XwSpace.cardPad, vertical: 48),
          children: [
            Center(
              child: Text(text, textAlign: TextAlign.center, style: xwText(XwText.sub, color: p.tx3)),
            ),
          ],
        );

    if (_tab == MatterDrawerTab.waiting) {
      // 电脑上的会话在问你的，不在这里答，点过去。
      final asking = widget.model.questions.length;
      final sessions = XwLink(
        run: true,
        label: '${tr('m.features.me.me_settings.6')} · $asking',
        onTap: () => context.push('/sessions'),
      );
      final links = [
        if (waitingIssues > 0)
          XwLink(
            run: true,
            label: '${tr('m.board.title')} · $waitingIssues',
            onTap: () {
              final router = GoRouter.of(context);
              Navigator.pop(context);
              router.push('/issues');
            },
          ),
        if (asking > 0) sessions,
      ];
      if (waitingCards.isEmpty && links.isEmpty) {
        return empty(tr('m.v04.drawer.empty_waiting'));
      }
      if (_swipeMode && waitingCards.isNotEmpty) {
        final idx = _swipeIndex.clamp(0, waitingCards.length - 1);
        final card = waitingCards[idx];
        final isStale = ref.watch(matterListControllerProvider).isCardStale(card);
        return ListView(
          controller: scrollController,
          padding: const EdgeInsets.all(XwSpace.cardPad),
          children: [
            Center(
              child: Text(
                tr('m.v04.drawer.swipe_progress', {'i': idx + 1, 'n': waitingCards.length}),
                style: xwText(XwText.cap, color: p.tx3, weight: FontWeight.w600),
              ),
            ),
            const SizedBox(height: XwSpace.gap),
            SwipeCard(
              key: ValueKey('drawer-swipe-${card.id}'),
              primary: isStale ? null : card.primary,
              reject: card.secondary.where((a) => a.decision == Decision.reject).firstOrNull,
              enabled: !widget.model.locked && widget.model.canAct && !isStale,
              onDecision: (action, dismiss) async {
                await dismiss();
                await widget.model.act(card, action.decision);
                return widget.model.notes(card.id).error == null;
              },
              child: ThreadDock(
                model: widget.model,
                card: card,
                inline: true,
                staleDraft: isStale,
                onEdit: () => widget.onEditCard(card),
                onAsk: () => widget.onAskCard(card),
              ),
            ),
            if (waitingCards.length > 1) ...[
              const SizedBox(height: XwSpace.gap),
              XwButton(
                label: tr('m.v04.drawer.skip_next'),
                expand: false,
                onPressed: () => setState(() => _swipeIndex = (idx + 1) % waitingCards.length),
              ),
            ],
          ],
        );
      }
      return ListView.separated(
        controller: scrollController,
        padding: const EdgeInsets.all(XwSpace.cardPad),
        itemCount: waitingCards.length + links.length,
        separatorBuilder: (_, _) => const SizedBox(height: XwSpace.gap),
        itemBuilder: (_, i) {
          if (i >= waitingCards.length) return links[i - waitingCards.length];
          final card = waitingCards[i];
          final isStale = ref.watch(matterListControllerProvider).isCardStale(card);
          return ThreadDock(
            key: ValueKey('drawer-card-${card.id}'),
            model: widget.model,
            card: card,
            inline: true,
            staleDraft: isStale,
            onEdit: () => widget.onEditCard(card),
            onAsk: () => widget.onAskCard(card),
          );
        },
      );
    }

    if (_tab == MatterDrawerTab.checking) {
      return UnknownActionsTabView(scrollController: scrollController, rows: unknownRows);
    }

    if (_tab == MatterDrawerTab.running) {
      if (runningCards.isEmpty && openMatters.isEmpty) {
        return empty(tr('m.v04.drawer.empty_running'));
      }
      return ListView(
        controller: scrollController,
        padding: const EdgeInsets.all(XwSpace.cardPad),
        children: [
          for (final card in runningCards) ...[
            CardView(
              card: card,
              onDecision: (c, action, {choiceId}) => widget.model.act(c, action.decision),
            ),
            const SizedBox(height: XwSpace.gap),
          ],
          for (final matter in openMatters) ...[
            _MatterSummaryCard(matter: matter),
            const SizedBox(height: XwSpace.gap),
          ],
        ],
      );
    }

    if (_tab == MatterDrawerTab.waitingOthers) {
      if (waitingOthersMatters.isEmpty) {
        return empty(tr('m.v04.drawer.empty_others'));
      }
      return ListView.separated(
        controller: scrollController,
        padding: const EdgeInsets.all(XwSpace.cardPad),
        itemCount: waitingOthersMatters.length,
        separatorBuilder: (_, _) => const SizedBox(height: XwSpace.gap),
        itemBuilder: (_, i) => _MatterSummaryCard(matter: waitingOthersMatters[i]),
      );
    }

    if (closedMatters.isEmpty && deliveredCards.isEmpty && sessionCorrections.isEmpty) {
      return empty(tr('m.v04.drawer.empty_done'));
    }
    return ListView(
      controller: scrollController,
      padding: const EdgeInsets.all(XwSpace.cardPad),
      children: [
        for (final card in deliveredCards) ...[
          CardView(
            card: card,
            onDecision: (c, action, {choiceId}) => c.intent == 'delivery_next' && action.decision == Decision.approve
                ? widget.model.prepareDelivery(c, choiceId)
                : widget.model.act(c, action.decision),
          ),
          const SizedBox(height: XwSpace.gap),
        ],
        for (final matter in closedMatters) ...[
          _MatterSummaryCard(matter: matter),
          const SizedBox(height: XwSpace.gap),
        ],
        if (sessionCorrections.isNotEmpty) SessionCorrectionsSection(rows: sessionCorrections),
      ],
    );
  }
}

class _MatterSummaryCard extends ConsumerWidget {
  const _MatterSummaryCard({required this.matter});
  final AppMatterSummary matter;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final p = context.xw;
    final tone = matter.hasStaleDraft
        ? CardTone.wait
        : matter.isClosed
        ? CardTone.done
        : CardTone.xuanwu;
    final label = matter.hasStaleDraft
        ? tr('m.v04.drawer.status_stale')
        : switch (matter.status) {
            'waiting_user' => tr('m.v04.drawer.seg_waiting'),
            'waiting_others' => tr('m.v04.drawer.seg_others'),
            'done' => tr('m.v04.drawer.seg_done'),
            'dropped' => tr('m.v04.drawer.status_dropped'),
            _ => tr('m.v04.drawer.seg_running'),
          };
    return XwCard(
      head: XwCardHead(
        tone: tone,
        icon: matter.hasStaleDraft ? Icons.sync_problem_rounded : Icons.layers_outlined,
        label: label,
        trailing: matter.projectId.isNotEmpty
            ? Text(matter.projectId, style: xwText(XwText.cap, color: p.tx3))
            : null,
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Text(matter.title, style: xwText(XwText.h, weight: FontWeight.w700, color: p.tx)),
          if (matter.summary.isNotEmpty || matter.intentPreview.isNotEmpty) ...[
            const SizedBox(height: 6),
            Text(
              matter.summary.isNotEmpty ? matter.summary : matter.intentPreview,
              style: xwText(XwText.sub, color: p.tx2),
            ),
          ],
          if (matter.hasStaleDraft) ...[
            const SizedBox(height: 8),
            Container(
              padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 8),
              decoration: BoxDecoration(color: p.waitSoft, borderRadius: BorderRadius.circular(XwRadius.inner)),
              child: Text(
                tr('m.v04.drawer.stale_hint'),
                style: xwText(XwText.cap, color: p.wait, weight: FontWeight.w600),
              ),
            ),
          ],
          const SizedBox(height: 8),
          Row(
            children: [
              ThreadAction(tr('m.v04.drawer.why_amend'), () => showMatterWhySheet(context, ref, matter)),
              const Spacer(),
              if (!matter.isClosed)
                ThreadAction(tr('m.v04.drawer.mark_done'), () async {
                  try {
                    await ref.read(matterListControllerProvider.notifier).setStatus(matter.id, 'done');
                  } catch (e) {
                    if (context.mounted) {
                      ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(userFacingError(e))));
                    }
                  }
                }),
            ],
          ),
        ],
      ),
    );
  }
}

/// 原话与追加要求底部抽屉（原生支持下滑关闭）。
Future<void> showMatterWhySheet(BuildContext context, WidgetRef ref, AppMatterSummary matter) {
  return threadSheet<void>(
    context,
    tr('m.v04.drawer.why_amend'),
    (sheetContext) => _MatterWhyBody(matter: matter),
  );
}

class _MatterWhyBody extends ConsumerStatefulWidget {
  const _MatterWhyBody({required this.matter});
  final AppMatterSummary matter;
  @override
  ConsumerState<_MatterWhyBody> createState() => _MatterWhyBodyState();
}

class _MatterWhyBodyState extends ConsumerState<_MatterWhyBody> {
  final _input = TextEditingController();
  AppMatterDetail? _detail;
  bool _loading = true;
  bool _submitting = false;
  String? _error;
  final Set<String> _correctedProposals = {};

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    final api = ref.read(matterApiProvider);
    if (api == null) {
      setState(() => _loading = false);
      return;
    }
    try {
      final detail = await api.readMatter(widget.matter.id);
      if (mounted) setState(() => _detail = detail);
    } catch (e) {
      if (mounted) setState(() => _error = userFacingError(e));
    } finally {
      if (mounted) setState(() => _loading = false);
    }
  }

  Future<void> _submitAmend() async {
    final text = _input.text.trim();
    if (text.isEmpty || _submitting) return;
    setState(() {
      _submitting = true;
      _error = null;
    });
    try {
      await ref.read(matterListControllerProvider.notifier).amend(widget.matter.id, text);
      _input.clear();
      await _load();
    } catch (e) {
      if (mounted) setState(() => _error = userFacingError(e));
    } finally {
      if (mounted) setState(() => _submitting = false);
    }
  }

  Future<void> _correctFactNotice(String proposalId) async {
    if (proposalId.isEmpty || _submitting) return;
    final note = await threadTextInput(
      context,
      tr('m.v04.fact_notice.correct_title'),
      '',
      maxLength: 300,
      singleLine: true,
    );
    if (note == null || !mounted) return;
    setState(() {
      _submitting = true;
      _error = null;
    });
    try {
      await ref.read(matterListControllerProvider.notifier).correctFactNotice(
            widget.matter.id,
            proposalId,
            note: note,
          );
      if (mounted) {
        setState(() => _correctedProposals.add(proposalId));
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(content: Text(tr('m.v04.fact_notice.correct_done'))),
        );
      }
      await _load();
    } catch (e) {
      if (mounted) setState(() => _error = userFacingError(e));
    } finally {
      if (mounted) setState(() => _submitting = false);
    }
  }

  @override
  void dispose() {
    _input.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final p = context.xw;
    final intents = _detail?.intents ?? const <AppMatterIntent>[];
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        if (_loading)
          Padding(
            padding: const EdgeInsets.symmetric(vertical: 16),
            child: Center(child: CircularProgressIndicator(strokeWidth: 2, color: p.tx3)),
          )
        else ...[
          if (_error != null)
            Padding(
              padding: const EdgeInsets.only(bottom: 8),
              child: Text(_error!, style: xwText(XwText.sub, color: p.bad)),
            ),
          if (intents.isEmpty && widget.matter.intentPreview.isNotEmpty)
            Container(
              padding: const EdgeInsets.all(12),
              decoration: BoxDecoration(color: p.s2, borderRadius: BorderRadius.circular(XwRadius.inner)),
              child: Text(widget.matter.intentPreview, style: xwText(XwText.body, color: p.tx)),
            ),
          for (final intent in intents) ...[
            Text(
              intent.kind == 'owner_amendment' ? tr('m.v04.drawer.amend_tag') : tr('m.v04.drawer.origin_tag'),
              style: xwText(XwText.cap, weight: FontWeight.w700, color: intent.kind == 'owner_amendment' ? p.accentInk : p.tx3),
            ),
            const SizedBox(height: 4),
            Container(
              padding: const EdgeInsets.all(12),
              decoration: BoxDecoration(
                color: intent.kind == 'owner_amendment' ? p.accentSoft : p.s2,
                borderRadius: BorderRadius.circular(XwRadius.inner),
              ),
              child: Text(intent.rawQuote, style: xwText(XwText.body, color: p.tx)),
            ),
            const SizedBox(height: XwSpace.gap),
          ],
          for (final ev in (_detail?.events ?? const <AppMatterEvent>[]).where((e) => e.isOwnerProgress && e.ownerProgressText.isNotEmpty)) ...[
            Text(
              tr(ev.kind == 'owner_replied' ? 'm.v04.matter.owner_replied' : 'm.v04.matter.owner_progress', {'text': ev.ownerProgressText}),
              style: xwText(XwText.sub, color: p.tx2),
            ),
            const SizedBox(height: XwSpace.gap),
          ],
          for (final ev in (_detail?.events ?? const <AppMatterEvent>[]).where((e) => e.isFactNoticeSent && e.factNoticeText.isNotEmpty)) ...[
            Container(
              padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
              decoration: BoxDecoration(
                color: p.s2,
                borderRadius: BorderRadius.circular(XwRadius.inner),
              ),
              child: Row(
                crossAxisAlignment: CrossAxisAlignment.center,
                children: [
                  Expanded(
                    child: Text(
                      tr('m.v04.fact_notice.sent', {'text': ev.factNoticeText}),
                      style: xwText(XwText.sub, color: p.tx),
                    ),
                  ),
                  const SizedBox(width: 8),
                  ThreadAction(
                    _correctedProposals.contains(ev.factNoticeProposalId)
                        ? tr('m.v04.fact_notice.corrected')
                        : tr('m.v04.fact_notice.correct'),
                    ev.factNoticeProposalId.isEmpty || _correctedProposals.contains(ev.factNoticeProposalId) || _submitting
                        ? null
                        : () => _correctFactNotice(ev.factNoticeProposalId),
                  ),
                ],
              ),
            ),
            const SizedBox(height: XwSpace.gap),
          ],
          const SizedBox(height: 4),
          Row(
            children: [
              Expanded(
                child: TextField(
                  controller: _input,
                  enabled: !_submitting,
                  style: xwText(XwText.body, color: p.tx),
                  decoration: InputDecoration(
                    hintText: tr('m.v04.drawer.amend_hint'),
                    hintStyle: xwText(XwText.sub, color: p.tx3),
                    filled: true,
                    fillColor: p.s2,
                    contentPadding: const EdgeInsets.symmetric(horizontal: 14, vertical: 10),
                    border: OutlineInputBorder(
                      borderRadius: BorderRadius.circular(XwRadius.pill),
                      borderSide: BorderSide.none,
                    ),
                  ),
                  onSubmitted: (_) => _submitAmend(),
                ),
              ),
              const SizedBox(width: 8),
              XwButton(
                label: _submitting ? tr('m.v04.drawer.submitting') : tr('m.v04.drawer.submit_amend'),
                expand: false,
                variant: XwButtonVariant.primary,
                onPressed: _submitting ? null : _submitAmend,
              ),
            ],
          ),
        ],
      ],
    );
  }
}
