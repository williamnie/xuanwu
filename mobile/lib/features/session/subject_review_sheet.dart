import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../contract/app_subjects.dart';
import '../../data/hub_client.dart';
import '../../design/theme.dart';
import '../../design/tokens.g.dart';
import '../../design/widgets.dart';
import '../../l10n/l10n.dart';
import '../../state/subject_review_state.dart';

Future<void> showSubjectReview(BuildContext context, String key) =>
    showModalBottomSheet<void>(
      context: context,
      isScrollControlled: true,
      useSafeArea: true,
      backgroundColor: context.xw.s1,
      shape: RoundedRectangleBorder(
        borderRadius: BorderRadius.vertical(
          top: Radius.circular(XwRadius.card),
        ),
      ),
      builder: (_) => SubjectReviewSheet(subjectKey: key),
    );

class SubjectReviewSheet extends ConsumerStatefulWidget {
  const SubjectReviewSheet({super.key, required this.subjectKey});
  final String subjectKey;

  @override
  ConsumerState<SubjectReviewSheet> createState() => _SubjectReviewSheetState();
}

class _SubjectReviewSheetState extends ConsumerState<SubjectReviewSheet> {
  final _requirements = TextEditingController(),
      _paths = TextEditingController(),
      _base = TextEditingController();
  String? _selection, _message;
  bool _busy = true, _pending = false, _done = false;

  @override
  void initState() {
    super.initState();
    _restore();
  }

  Future<void> _restore() async {
    final actions = ref.read(subjectReviewProvider);
    try {
      final pending = await actions?.pending(widget.subjectKey) != null;
      if (mounted)
        setState(() {
          _busy = false;
          _pending = pending;
        });
    } catch (error) {
      if (mounted)
        setState(() {
          _busy = false;
          _message = userFacingError(error);
        });
    }
  }

  @override
  void dispose() {
    _requirements.dispose();
    _paths.dispose();
    _base.dispose();
    super.dispose();
  }

  Future<void> _act(
    Future<SubjectReceipt?> Function() work,
    SubjectReviewActions actions,
  ) async {
    if (_busy) return;
    setState(() {
      _busy = true;
      _message = null;
    });
    try {
      final receipt = await work();
      if (!mounted) return;
      setState(() {
        _done = receipt?.applied == true;
        _pending = !_done;
        _message = tr(
          _done ? 'm.subject_review.accepted' : 'm.subject_review.unconfirmed',
        );
      });
    } catch (error) {
      final pending = await actions
          .pending(widget.subjectKey)
          .then((id) => id != null, onError: (Object _) => true);
      if (!mounted) return;
      setState(() {
        _pending = pending;
        _message = pending
            ? tr('m.subject_review.unconfirmed')
            : userFacingError(error);
      });
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  void _submit(SubjectCommits target, SubjectReviewActions actions) {
    final sha = _selection;
    final want = _requirements.text.trim();
    final paths = _paths.text
        .split('\n')
        .map((part) => part.trim())
        .where((part) => part.isNotEmpty)
        .toSet()
        .toList();
    final base = _base.text.trim();
    if (sha == null || want.isEmpty || paths.isEmpty) {
      setState(() => _message = tr('m.subject_review.complete_form'));
      return;
    }
    FocusScope.of(context).unfocus();
    _act(
      () => actions.submit(
        target,
        sha,
        [want],
        paths,
        base.isEmpty ? null : base,
      ),
      actions,
    );
  }

  @override
  Widget build(BuildContext context) {
    final p = context.xw;
    final commits = ref.watch(subjectCommitsProvider(widget.subjectKey));
    final actions = ref.watch(subjectReviewProvider);
    final disabled = _pending || _busy || _done;
    final inset = MediaQuery.viewInsetsOf(context).bottom;
    final fieldStyle = xwText(XwText.sub, color: p.tx);
    InputDecoration field(String label) => InputDecoration(
      labelText: label,
      labelStyle: xwText(XwText.sub, color: p.tx2),
      counterText: '',
      filled: true,
      fillColor: p.s2,
      border: OutlineInputBorder(
        borderRadius: BorderRadius.circular(XwRadius.inner),
        borderSide: BorderSide.none,
      ),
    );
    return SingleChildScrollView(
      padding: EdgeInsets.fromLTRB(
        XwSpace.gutter,
        XwSpace.cardPad,
        XwSpace.gutter,
        XwSpace.cardPad + inset,
      ),
      child: Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.stretch,
        spacing: XwSpace.gap,
        children: [
          Text(
            tr('m.subject_review.title'),
            style: xwText(XwText.h, weight: FontWeight.w800, color: p.tx),
          ),
          if (_message != null)
            Text(
              _message!,
              style: xwText(XwText.sub, color: _pending ? p.wait : p.tx2),
            ),
          if (_pending)
            XwButton(
              label: tr('m.subject_review.lookup'),
              expand: false,
              onPressed: _busy || actions == null
                  ? null
                  : () =>
                        _act(() => actions.lookup(widget.subjectKey), actions),
            )
          else if (!_done)
            commits.when(
              loading: () => const Center(child: XwOrb()),
              error: (error, _) => Column(
                children: [
                  Text(
                    userFacingError(error),
                    style: xwText(XwText.sub, color: p.bad),
                  ),
                  XwButton(
                    label: tr('m.subject_review.refresh'),
                    expand: false,
                    onPressed: () => ref.invalidate(
                      subjectCommitsProvider(widget.subjectKey),
                    ),
                  ),
                ],
              ),
              data: (target) => target == null || target.commits.isEmpty
                  ? Text(
                      tr('m.subject_review.empty'),
                      style: xwText(XwText.sub, color: p.tx2),
                    )
                  : Column(
                      crossAxisAlignment: CrossAxisAlignment.stretch,
                      spacing: XwSpace.gap,
                      children: [
                        DropdownButtonFormField<String>(
                          initialValue:
                              target.commits.any(
                                (commit) => commit.sha == _selection,
                              )
                              ? _selection
                              : null,
                          isExpanded: true,
                          style: fieldStyle,
                          decoration: field(tr('m.subject_review.commit')),
                          items: [
                            for (final commit in target.commits)
                              DropdownMenuItem(
                                value: commit.sha,
                                child: Text(
                                  '${commit.sha.substring(0, 12)}  ${commit.title}',
                                  overflow: TextOverflow.ellipsis,
                                ),
                              ),
                          ],
                          onChanged: disabled
                              ? null
                              : (value) => setState(() => _selection = value),
                        ),
                        TextField(
                          controller: _requirements,
                          enabled: !disabled,
                          maxLength: 1000,
                          maxLines: 2,
                          style: fieldStyle,
                          decoration: field(
                            tr('m.subject_review.requirements'),
                          ),
                        ),
                        TextField(
                          controller: _paths,
                          enabled: !disabled,
                          maxLines: 2,
                          style: fieldStyle,
                          decoration: field(tr('m.subject_review.paths')),
                        ),
                        TextField(
                          controller: _base,
                          enabled: !disabled,
                          maxLength: 64,
                          style: fieldStyle,
                          decoration: field(tr('m.subject_review.base')),
                        ),
                        XwButton(
                          label: tr('m.subject_review.start'),
                          variant: XwButtonVariant.run,
                          expand: false,
                          onPressed: disabled || actions == null
                              ? null
                              : () => _submit(target, actions),
                        ),
                      ],
                    ),
            ),
        ],
      ),
    );
  }
}
