import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:mobile_scanner/mobile_scanner.dart';

import '../../app/providers.dart';
import '../../data/hub_client.dart';
import '../../data/pairing.dart';
import '../../design/theme.dart';
import '../../design/tokens.g.dart';
import '../../design/widgets.dart';
import '../../state/assistant_name.dart';
import '../../l10n/l10n.dart';

/// 扫码或粘贴同一配对串；只有握手通过后才保存。
class PairPage extends ConsumerStatefulWidget {
  const PairPage({super.key, this.scannerBuilder});
  final Widget Function(ValueChanged<String>)? scannerBuilder;
  @override
  ConsumerState<PairPage> createState() => _PairPageState();
}

class _PairPageState extends ConsumerState<PairPage> {
  final _input = TextEditingController();
  String? _error;
  bool _busy = false;
  bool _manual = false;

  @override
  void dispose() { _input.dispose(); super.dispose(); }

  Future<void> _pair([String? scanned]) async {
    if (_busy) return;
    final connection = parsePairingUri(scanned ?? _input.text);
    if (connection == null) { setState(() => _error = tr('m.features.pairing.pair_page.1')); return; }
    setState(() { _busy = true; _error = null; });
    try {
      await ref.read(hubConnectionProvider.notifier).pair(connection);
      if (mounted) context.go('/');
    } on HubException catch (e) {
      if (mounted) setState(() => _error = e.message);
    } on Object {
      if (mounted) setState(() => _error = tr('m.features.pairing.pair_page.2'));
    } finally { if (mounted) setState(() => _busy = false); }
  }

  @override
  Widget build(BuildContext context) {
    final p = context.xw;
    return Scaffold(body: SafeArea(child: SingleChildScrollView(
      padding: const EdgeInsets.all(XwSpace.cardPad),
      child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
        const SizedBox(height: XwSpace.cardPad),
        const XwOrb(),
        const SizedBox(height: XwSpace.cardPad),
        Text(tr('m.features.pairing.pair_page.3', {'defaultAssistantName': defaultAssistantName}), style: xwText(XwText.title, weight: FontWeight.w800, color: p.tx, height: 1.25)),
        const SizedBox(height: XwSpace.gutter),
        Text(tr('m.features.pairing.pair_page.4'), style: xwText(XwText.say, color: p.tx)),
        const SizedBox(height: XwSpace.cardPad),
        if (_manual) TextField(
          controller: _input, enabled: !_busy, minLines: 2, maxLines: 4,
          autocorrect: false, enableSuggestions: false,
          style: xwText(XwText.sub, color: p.tx, mono: true),
          decoration: InputDecoration(labelText: tr('m.features.pairing.pair_page.5'), hintText: 'xuanwu://pair?hub=…&token=…', filled: true, fillColor: p.s1,
            border: OutlineInputBorder(borderRadius: BorderRadius.circular(XwRadius.inner), borderSide: BorderSide.none)),
        ) else AspectRatio(aspectRatio: 1, child: ClipRRect(
          borderRadius: BorderRadius.circular(XwRadius.sheet),
          child: _busy ? const Center(child: XwOrb()) : widget.scannerBuilder?.call((value) => _pair(value)) ?? MobileScanner(
            onDetect: (capture) {
              for (final barcode in capture.barcodes) {
                if (barcode.rawValue != null && parsePairingUri(barcode.rawValue!) != null) { _pair(barcode.rawValue); break; }
              }
            },
            errorBuilder: (_, _) => Center(child: Text(tr('m.features.pairing.pair_page.6'), style: xwText(XwText.sub, color: p.tx2))),
          ),
        )),
        if (_error != null) Padding(padding: const EdgeInsets.symmetric(vertical: XwSpace.gap), child: Text(_error!, style: xwText(XwText.sub, color: p.bad))),
        const SizedBox(height: XwSpace.cardPad),
        Text(tr('m.features.pairing.pair_page.7'), style: xwText(XwText.sub, color: p.tx2)),
        const SizedBox(height: XwSpace.gutter),
        Row(children: [XwButton(label: _manual ? tr('m.features.pairing.pair_page.8') : tr('m.features.pairing.pair_page.5'), onPressed: _busy ? null : () => setState(() => _manual = !_manual))]),
        if (_manual) ...[
          const SizedBox(height: XwSpace.gap),
          Row(children: [XwButton(label: _busy ? tr('m.features.pairing.pair_page.9') : tr('m.features.pairing.pair_page.10'), variant: XwButtonVariant.primary, onPressed: _busy ? null : () => _pair())]),
        ],
      ]),
    )));
  }
}
