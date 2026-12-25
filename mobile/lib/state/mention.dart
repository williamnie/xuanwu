import 'package:flutter/widgets.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../app/providers.dart';
import '../contract/app_contract.dart';
import '../data/feed_repository.dart';

/// 光标前面正在打的 @。规则和网页（backend-ts/src/core/web/mention.ts）、桌宠一样，题面共用一份。
class Mention {
  const Mention._(this.word, this._text, this._caret);
  final String word;
  final String _text;
  final int _caret;

  /// 把正在打的那一截换成 [id]，光标停在后面。
  TextEditingValue put(String id) {
    final from = _caret - word.length;
    final rest = _text.substring(_caret);
    return TextEditingValue(
      text: '${_text.substring(0, from)}$id ${rest.startsWith(' ') ? rest.substring(1) : rest}',
      selection: TextSelection.collapsed(offset: from + id.length + 1),
    );
  }
}

/// 前面紧挨着字母数字的不算，那是邮箱。
final _typing = RegExp(r'(?:^|[^A-Za-z0-9._%+-])@([\p{L}\p{N}_-]*)$', unicode: true);

Mention? mentionAt(String text, int caret) {
  if (caret < 0 || caret > text.length) return null;
  final found = _typing.firstMatch(text.substring(0, caret));
  return found == null ? null : Mention._(found[1]!, text, caret);
}

/// 编号、名字的开头对得上的。
List<AppAgent> pickAgents(List<AppAgent> all, String word) {
  final start = word.toLowerCase();
  return [for (final one in all) if (one.id.toLowerCase().startsWith(start) || one.name.toLowerCase().startsWith(start)) one];
}

/// 能 @ 谁。问不到（老玄武没有这一项、断网）就是空的，输入框照常用。
final agentListProvider = NotifierProvider<AgentListController, List<AppAgent>>(AgentListController.new);

class AgentListController extends Notifier<List<AppAgent>> {
  @override
  List<AppAgent> build() {
    ref.watch(feedRepositoryProvider);
    return const [];
  }

  Future<void> refresh() async {
    final repo = ref.read(feedRepositoryProvider);
    if (repo is! AgentListRepository) return;
    var next = const <AppAgent>[];
    try {
      next = (await (repo as AgentListRepository).agents()).agents;
    } on Object {
      // 不弹就是了，不打扰主人打字。
    }
    if (ref.mounted && identical(ref.read(feedRepositoryProvider), repo)) state = next;
  }
}
