import 'dart:async';

import 'package:flutter/foundation.dart';

import '../contract/app_contract.dart';
import '../data/feed_repository.dart';
import '../data/hub_client.dart';

enum DraftStatus { uploading, ready, failed }

/// 输入框里还没发出去的一个附件：选中就开始上传，发之前都要传完。
class DraftAttachment {
  DraftAttachment(this.path, this.name, {required this.image});
  final String path, name;
  final bool image;
  DraftStatus status = DraftStatus.uploading;
  AppAttachment? uploaded;
  String? error;
}

/// 本地选中的文件（相册、拍照、文件选择器的结果统一成这个）。
typedef LocalFile = ({String path, String name});

/// 对话输入框的附件草稿（设计 31 A，2026-11-28）。最多 [maxMessageAttachments] 个；
/// 只在支持附件的数据源上可用，页面经 [ThreadController] 拿到它，不直接发请求。
class ComposerAttachments extends ChangeNotifier {
  ComposerAttachments(this._repo);
  final AttachmentRepository? _repo;
  final items = <DraftAttachment>[];
  bool _disposed = false;

  bool get supported => _repo != null;
  bool get isEmpty => items.isEmpty;
  int get remaining => maxMessageAttachments - items.length;
  bool get uploading => items.any((item) => item.status == DraftStatus.uploading);
  bool get failed => items.any((item) => item.status == DraftStatus.failed);

  /// 全部传完才能发；有失败的要先重试或去掉。
  bool get ready => items.isNotEmpty && items.every((item) => item.status == DraftStatus.ready);
  List<AppAttachment> get uploaded => [for (final item in items) ?item.uploaded];

  static bool looksLikeImage(String name) => RegExp(r'\.(png|jpe?g|gif|webp|heic|heif)$', caseSensitive: false).hasMatch(name);

  /// 加入并开始上传；超出上限的部分不收，返回实际加入的个数。
  int add(List<LocalFile> files) {
    if (_repo == null) return 0;
    final accepted = files.take(remaining).toList();
    for (final file in accepted) {
      final draft = DraftAttachment(file.path, file.name, image: looksLikeImage(file.name));
      items.add(draft);
      unawaited(_upload(draft));
    }
    _changed();
    return accepted.length;
  }

  void remove(DraftAttachment draft) {
    items.remove(draft);
    _changed();
  }

  void retry(DraftAttachment draft) {
    if (draft.status != DraftStatus.failed) return;
    draft.status = DraftStatus.uploading;
    draft.error = null;
    _changed();
    unawaited(_upload(draft));
  }

  void clear() {
    items.clear();
    _changed();
  }

  Future<void> _upload(DraftAttachment draft) async {
    try {
      final uploaded = await _repo!.upload(draft.path, draft.name);
      if (!items.contains(draft)) return;
      draft
        ..uploaded = uploaded
        ..status = DraftStatus.ready;
    } catch (error) {
      if (!items.contains(draft)) return;
      draft
        ..status = DraftStatus.failed
        ..error = userFacingError(error);
    }
    _changed();
  }

  void _changed() {
    if (!_disposed) notifyListeners();
  }

  @override
  void dispose() {
    _disposed = true;
    super.dispose();
  }
}
