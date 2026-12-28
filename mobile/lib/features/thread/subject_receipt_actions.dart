import 'package:flutter/widgets.dart';

import '../../design/tokens.g.dart';
import '../../design/widgets.dart';
import '../../l10n/l10n.dart';

/// 查不到回执时保留原编号，另给一个明确的撤回操作。
class SubjectReceiptActions extends StatelessWidget {
  const SubjectReceiptActions({
    super.key,
    required this.missingId,
    required this.onCheck,
  });
  final String? missingId;
  final ValueChanged<String?>? onCheck;

  @override
  Widget build(BuildContext context) => Wrap(
    spacing: XwSpace.gap,
    runSpacing: XwSpace.gap,
    children: [
      XwButton(
        label: tr('m.subject_review.lookup'),
        expand: false,
        onPressed: onCheck == null ? null : () => onCheck!(null),
      ),
      if (missingId != null)
        XwButton(
          label: tr('m.subject_review.withdraw'),
          expand: false,
          onPressed: onCheck == null ? null : () => onCheck!(missingId),
        ),
    ],
  );
}
