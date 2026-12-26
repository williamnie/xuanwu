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

/// 名单里的一行：一个 AI，或者一个项目。
class MentionOption {
  const MentionOption({required this.id, required this.name, this.also = const [], this.project = false, this.problem, this.where = ''});
  final String id, name;

  /// 打这些也找得到。
  final List<String> also;
  final bool project;

  /// 现在用不了的原因。名单里只变灰，不写出来。
  final String? problem;

  /// 项目在哪台电脑上。
  final String where;
}

/// AI 在前，项目在后。
List<MentionOption> mentionOptions(AppAgentList list) => [
  for (final one in list.agents) MentionOption(id: one.id, name: one.name, problem: one.problem),
  for (final one in list.projects ?? const <AppProject>[]) MentionOption(id: one.id, name: one.id, also: one.aliases, project: true, where: one.note),
];

/// 编号、名字、别名的开头对得上的。
List<MentionOption> pickMentions(List<MentionOption> all, String word) {
  final start = word.toLowerCase();
  return [for (final one in all) if ([one.id, one.name, ...one.also].any((name) => name.toLowerCase().startsWith(start))) one];
}

/// 能 @ 谁、哪些项目。问不到（老玄武没有这一项、断网）就是空的，输入框照常用。
final agentListProvider = NotifierProvider<AgentListController, List<MentionOption>>(AgentListController.new);

class AgentListController extends Notifier<List<MentionOption>> {
  @override
  List<MentionOption> build() {
    ref.watch(feedRepositoryProvider);
    return const [];
  }

  Future<void> refresh() async {
    final repo = ref.read(feedRepositoryProvider);
    if (repo is! AgentListRepository) return;
    var next = const <MentionOption>[];
    try {
      next = mentionOptions(await (repo as AgentListRepository).agents());
    } on Object {
      // 不弹就是了，不打扰主人打字。
    }
    if (ref.mounted && identical(ref.read(feedRepositoryProvider), repo)) state = next;
  }
}
