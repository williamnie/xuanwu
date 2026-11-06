import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../app/providers.dart';
import '../../data/hub_client.dart';
import '../../data/pairing.dart';
import '../../design/theme.dart';
import '../../design/tokens.g.dart';
import '../../design/widgets.dart';

/// 第一次打开：连上 hub（设计稿 07）。
/// 骨架只支持粘贴配对串；M1 接 mobile_scanner 扫桌面端二维码。
class PairPage extends ConsumerStatefulWidget {
  const PairPage({super.key});

  @override
  ConsumerState<PairPage> createState() => _PairPageState();
}

class _PairPageState extends ConsumerState<PairPage> {
  final _input = TextEditingController();
  String? _error;
  bool _busy = false;

  @override
  void dispose() {
    _input.dispose();
    super.dispose();
  }

  Future<void> _pair() async {
    final connection = parsePairingUri(_input.text);
    if (connection == null) {
      setState(() => _error = '这不是玄武的配对码');
      return;
    }
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      await ref.read(hubConnectionProvider.notifier).pair(connection);
      if (mounted) context.go('/');
    } on HubException catch (e) {
      setState(() => _error = e.message);
    } on Object {
      setState(() => _error = '连不上这台 hub，检查手机和电脑是否在同一个网络');
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final p = context.xw;
    return Scaffold(
      body: SafeArea(
        child: Padding(
          padding: const EdgeInsets.fromLTRB(28, 56, 28, 32),
          child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
            const XwOrb(size: 18),
            const SizedBox(height: 28),
            Text('你好，我是玄武', style: xwText(XwText.title, weight: FontWeight.w800, color: p.tx, height: 1.25)),
            const SizedBox(height: 16),
            Text('我住在你的电脑上。在桌面端「设置 · 远程访问」生成配对码，扫一下或粘贴到这里。',
                style: xwText(XwText.say, color: p.tx, height: 1.55)),
            const SizedBox(height: 28),
            TextField(
              controller: _input,
              style: xwText(XwText.sub, color: p.tx, mono: true),
              minLines: 2,
              maxLines: 4,
              decoration: InputDecoration(
                hintText: 'xuanwu://pair?hub=…&token=…',
                hintStyle: xwText(XwText.sub, color: p.tx3, mono: true),
                filled: true,
                fillColor: p.s1,
                border: OutlineInputBorder(borderRadius: BorderRadius.circular(XwRadius.inner), borderSide: BorderSide.none),
              ),
            ),
            if (_error != null) ...[
              const SizedBox(height: 12),
              Text(_error!, style: xwText(XwText.sub, color: p.bad)),
            ],
            const Spacer(),
            Row(children: [Icon(Icons.lock_outline_rounded, size: 20, color: p.accentInk), const SizedBox(width: 10), Expanded(child: Text('消息和模型都留在你的电脑上。手机只是遥控器，推送里也不带内容。', style: xwText(XwText.sub, color: p.tx2)))]),
            const SizedBox(height: 16),
            Row(children: [XwButton(label: _busy ? '正在连接…' : '连上', variant: XwButtonVariant.primary, onPressed: _busy ? null : _pair)]),
          ]),
        ),
      ),
    );
  }
}
