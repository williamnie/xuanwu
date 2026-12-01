/// 对话附件（设计 31 A，2026-11-28）：输入框左侧「+」、待发缩略图、气泡里的图片和文件、看大图。
/// 只复用现有令牌：s1/s2/s3、tx/tx2/tx3、bad、scrim，圆角 tool / bubble。
library;

import 'dart:io';

import 'package:file_picker/file_picker.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:image_picker/image_picker.dart';

import '../../app/providers.dart';
import '../../contract/app_contract.dart';
import '../../data/hub_client.dart';
import '../../design/theme.dart';
import '../../design/tokens.g.dart';
import '../../state/composer_attachments.dart';
import 'thread_controls.dart';
import '../../l10n/l10n.dart';

/// 图片压到长边 2048、质量 85 再传：截图和照片都远低于 hub 的 10MB 上限。
const _maxImageSide = 2048.0;
const _imageQuality = 85;
const _thumb = 64.0;

enum _Source { gallery, camera, files }

/// 系统选择器；测试里替换。
final attachmentPickersProvider = Provider<AttachmentPickers>((ref) => const AttachmentPickers());

/// 输入框左侧的「+」：选相册、拍照或文件，加入待发附件。
class AttachmentAddButton extends ConsumerWidget {
  const AttachmentAddButton({super.key, required this.attachments, this.enabled = true});
  final ComposerAttachments attachments;
  final bool enabled;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final p = context.xw;
    final full = attachments.remaining <= 0;
    return SizedBox.square(
      dimension: 40,
      child: IconButton(
        tooltip: full ? tr('m.features.thread.attachment_views.1', {'maxMessageAttachments': maxMessageAttachments}) : tr('m.features.thread.attachment_views.2'),
        onPressed: !enabled || full ? null : () => _pick(context, ref.read(attachmentPickersProvider)),
        style: IconButton.styleFrom(
          backgroundColor: p.s2,
          foregroundColor: p.tx2,
          disabledBackgroundColor: p.s2,
          disabledForegroundColor: p.tx3,
          shape: const CircleBorder(),
          padding: EdgeInsets.zero,
        ),
        icon: const Icon(Icons.add_rounded, size: 22),
      ),
    );
  }

  Future<void> _pick(BuildContext context, AttachmentPickers pickers) async {
    final source = await threadSheet<_Source>(
      context,
      tr('m.features.thread.attachment_views.3'),
      (sheet) => Column(
        children: [
          ThreadRow(tr('m.features.thread.attachment_views.4'), () => Navigator.pop(sheet, _Source.gallery), leading: Icon(Icons.image_outlined, color: sheet.xw.tx2)),
          ThreadRow(tr('m.features.thread.attachment_views.5'), () => Navigator.pop(sheet, _Source.camera), leading: Icon(Icons.photo_camera_outlined, color: sheet.xw.tx2)),
          ThreadRow(tr('m.features.thread.attachment_views.6'), () => Navigator.pop(sheet, _Source.files), leading: Icon(Icons.description_outlined, color: sheet.xw.tx2)),
        ],
      ),
    );
    if (source == null || !context.mounted) return;
    final remaining = attachments.remaining;
    List<LocalFile> files;
    try {
      files = switch (source) {
        _Source.gallery => await pickers.gallery(remaining),
        _Source.camera => await pickers.camera(),
        _Source.files => await pickers.files(),
      };
    } catch (_) {
      if (context.mounted) _toast(context, source == _Source.camera ? tr('m.features.thread.attachment_views.7') : tr('m.features.thread.attachment_views.8'));
      return;
    }
    final added = attachments.add(files);
    if (context.mounted && added < files.length) _toast(context, tr('m.features.thread.attachment_views.9', {'maxMessageAttachments': maxMessageAttachments, 'v': files.length - added}));
  }
}

/// 系统相册、相机、文件选择器的薄封装。
class AttachmentPickers {
  const AttachmentPickers();

  Future<List<LocalFile>> gallery(int remaining) async {
    final picker = ImagePicker();
    final images = remaining > 1
        ? await picker.pickMultiImage(maxWidth: _maxImageSide, maxHeight: _maxImageSide, imageQuality: _imageQuality, limit: remaining)
        : [?await picker.pickImage(source: ImageSource.gallery, maxWidth: _maxImageSide, maxHeight: _maxImageSide, imageQuality: _imageQuality)];
    return [for (final image in images) (path: image.path, name: image.name)];
  }

  Future<List<LocalFile>> camera() async {
    final image = await ImagePicker().pickImage(source: ImageSource.camera, maxWidth: _maxImageSide, maxHeight: _maxImageSide, imageQuality: _imageQuality);
    return image == null ? const [] : [(path: image.path, name: image.name)];
  }

  Future<List<LocalFile>> files() async {
    final picked = await FilePicker.pickFiles();
    return [for (final file in picked) if (file.path case final path?) (path: path, name: file.name)];
  }
}

void _toast(BuildContext context, String text) {
  final p = context.xw;
  ScaffoldMessenger.of(context)
    ..hideCurrentSnackBar()
    ..showSnackBar(SnackBar(
      backgroundColor: p.s2,
      behavior: SnackBarBehavior.floating,
      shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(XwRadius.inner)),
      content: Text(text, style: xwText(XwText.sub, color: p.tx)),
    ));
}

/// 输入框里待发附件的缩略图：图片显示本地预览，文件显示类型和名字；右上角 ✕ 去掉，失败点一下重试。
class DraftAttachmentStrip extends StatelessWidget {
  const DraftAttachmentStrip({super.key, required this.attachments});
  final ComposerAttachments attachments;

  @override
  Widget build(BuildContext context) {
    final p = context.xw;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      mainAxisSize: MainAxisSize.min,
      children: [
        SizedBox(
          height: _thumb,
          child: ListView.separated(
            scrollDirection: Axis.horizontal,
            itemCount: attachments.items.length,
            separatorBuilder: (_, _) => const SizedBox(width: 8),
            itemBuilder: (context, index) => _DraftThumb(attachments.items[index], attachments),
          ),
        ),
        if (attachments.items.firstWhere((item) => item.error != null, orElse: () => DraftAttachment('', '', image: false)).error case final error?)
          Padding(
            padding: const EdgeInsets.only(top: 6),
            child: Text(error, maxLines: 2, overflow: TextOverflow.ellipsis, style: xwText(XwText.cap, color: p.bad)),
          ),
      ],
    );
  }
}

class _DraftThumb extends StatelessWidget {
  const _DraftThumb(this.draft, this.attachments);
  final DraftAttachment draft;
  final ComposerAttachments attachments;

  @override
  Widget build(BuildContext context) {
    final p = context.xw;
    final failed = draft.status == DraftStatus.failed;
    return Semantics(
      label: '${draft.image ? tr('m.common.image') : tr('m.common.file')} ${draft.name}${failed ? tr('m.common.upload_failed_retry') : draft.status == DraftStatus.uploading ? tr('m.common.uploading') : ''}',
      child: GestureDetector(
        onTap: failed ? () => attachments.retry(draft) : null,
        child: ClipRRect(
          borderRadius: BorderRadius.circular(XwRadius.tool),
          child: SizedBox.square(
            dimension: _thumb,
            child: Stack(fit: StackFit.expand, children: [
              if (draft.image)
                Image.file(File(draft.path), fit: BoxFit.cover, cacheWidth: 192, errorBuilder: (_, _, _) => _FileFace(draft.name))
              else
                _FileFace(draft.name),
              if (draft.status == DraftStatus.uploading)
                Positioned(
                  left: 6, right: 6, bottom: 6,
                  child: ClipRRect(
                    borderRadius: BorderRadius.circular(XwRadius.pill),
                    child: LinearProgressIndicator(minHeight: 4, color: p.tx, backgroundColor: p.scrim),
                  ),
                ),
              if (failed)
                ColoredBox(
                  color: p.scrim,
                  child: Center(child: Text(tr('m.features.thread.attachment_views.10'), style: xwText(XwText.cap, weight: FontWeight.w700, color: p.bad))),
                ),
              Positioned(
                top: 2, right: 2,
                child: SizedBox.square(
                  dimension: 28,
                  child: IconButton(
                    tooltip: tr('m.features.thread.attachment_views.11'),
                    padding: EdgeInsets.zero,
                    onPressed: () => attachments.remove(draft),
                    style: IconButton.styleFrom(backgroundColor: p.scrim, foregroundColor: p.tx, shape: const CircleBorder()),
                    icon: const Icon(Icons.close_rounded, size: 14),
                  ),
                ),
              ),
            ]),
          ),
        ),
      ),
    );
  }
}

/// 文件的缩略面：扩展名 + 名字前几个字。
class _FileFace extends StatelessWidget {
  const _FileFace(this.name);
  final String name;

  @override
  Widget build(BuildContext context) {
    final p = context.xw;
    final dot = name.lastIndexOf('.');
    final ext = dot > 0 && dot < name.length - 1 ? name.substring(dot + 1).toUpperCase() : tr('m.features.thread.attachment_views.12');
    return ColoredBox(
      color: p.s2,
      child: Padding(
        padding: const EdgeInsets.fromLTRB(6, 8, 6, 6),
        child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Text(ext.length > 5 ? ext.substring(0, 5) : ext, style: xwText(XwText.cap, weight: FontWeight.w700, color: p.tx2)),
          const Spacer(),
          Text(name, maxLines: 2, overflow: TextOverflow.ellipsis, style: xwText(XwText.cap, color: p.tx3, height: 1.2)),
        ]),
      ),
    );
  }
}

/// 气泡里的附件：图片排成一行可换行（点开看大图），文件是一行名字和大小。
class MessageAttachments extends StatelessWidget {
  const MessageAttachments({super.key, required this.attachments});
  final List<AppAttachment> attachments;

  @override
  Widget build(BuildContext context) {
    final images = attachments.where((a) => a.isImage).toList();
    final files = attachments.where((a) => !a.isImage).toList();
    return Column(crossAxisAlignment: CrossAxisAlignment.end, mainAxisSize: MainAxisSize.min, children: [
      if (images.isNotEmpty)
        Wrap(
          alignment: WrapAlignment.end,
          spacing: 6,
          runSpacing: 6,
          children: [
            for (final image in images)
              GestureDetector(
                onTap: () => Navigator.of(context).push(MaterialPageRoute<void>(builder: (_) => AttachmentImageViewer(attachment: image))),
                child: ClipRRect(
                  borderRadius: BorderRadius.circular(XwRadius.tool),
                  child: SizedBox(width: images.length == 1 ? 200 : 96, height: images.length == 1 ? 160 : 96, child: AttachmentImage(attachment: image)),
                ),
              ),
          ],
        ),
      for (final file in files) ...[
        const SizedBox(height: 6),
        _FileRow(file),
      ],
    ]);
  }
}

class _FileRow extends StatelessWidget {
  const _FileRow(this.file);
  final AppAttachment file;

  @override
  Widget build(BuildContext context) {
    final p = context.xw;
    return Container(
      constraints: const BoxConstraints(maxWidth: 260),
      padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
      decoration: BoxDecoration(color: p.s2, borderRadius: BorderRadius.circular(XwRadius.tool)),
      child: Row(mainAxisSize: MainAxisSize.min, children: [
        Icon(Icons.description_outlined, size: 20, color: p.tx2),
        const SizedBox(width: 8),
        Flexible(child: Text(file.name, maxLines: 1, overflow: TextOverflow.ellipsis, style: xwText(XwText.sub, color: p.tx))),
        const SizedBox(width: 8),
        Text(formatAttachmentSize(file.size), style: xwText(XwText.cap, color: p.tx3)),
      ]),
    );
  }
}

String formatAttachmentSize(int bytes) {
  if (bytes < 1024) return '$bytes B';
  if (bytes < 1024 * 1024) return '${(bytes / 1024).round()} KB';
  return '${(bytes / 1024 / 1024).toStringAsFixed(1)} MB';
}

/// 从 hub 读图（带设备令牌）。演示模式或没连上时显示占位。
class AttachmentImage extends ConsumerWidget {
  const AttachmentImage({super.key, required this.attachment, this.fit = BoxFit.cover});
  final AppAttachment attachment;
  final BoxFit fit;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final p = context.xw;
    final connection = ref.watch(hubConnectionProvider);
    final placeholder = ColoredBox(color: p.s2, child: Center(child: Icon(Icons.image_outlined, color: p.tx3)));
    if (connection == null) return placeholder;
    return Image.network(
      hubUri(connection, attachment.contentPath).toString(),
      headers: hubAuthHeaders(connection),
      fit: fit,
      semanticLabel: attachment.name,
      errorBuilder: (_, _, _) => placeholder,
      loadingBuilder: (context, child, progress) => progress == null ? child : placeholder,
    );
  }
}

class AttachmentImageViewer extends StatelessWidget {
  const AttachmentImageViewer({super.key, required this.attachment});
  final AppAttachment attachment;

  @override
  Widget build(BuildContext context) {
    final p = context.xw;
    return Scaffold(
      backgroundColor: p.bg,
      appBar: AppBar(
        backgroundColor: p.bg,
        foregroundColor: p.tx,
        title: Text(attachment.name, maxLines: 1, overflow: TextOverflow.ellipsis, style: xwText(XwText.sub, color: p.tx)),
      ),
      body: InteractiveViewer(
        maxScale: 5,
        child: Center(child: AttachmentImage(attachment: attachment, fit: BoxFit.contain)),
      ),
    );
  }
}
