import 'app_contract.dart';

class OwnerTodo {
  const OwnerTodo({
    required this.key,
    required this.version,
    required this.title,
    required this.linked,
    this.day,
    this.dayEnd,
    this.remindWall,
    this.repeat,
    this.nudge = false,
  });
  factory OwnerTodo.fromJson(Json json) => OwnerTodo(
    key: json['subjectKey'] as String,
    version: json['version'] as String,
    title: json['title'] as String,
    linked: json['linked'] as bool,
    day: json['day'] as String?,
    dayEnd: json['dayEnd'] as String?,
    remindWall: json['remindWall'] as String?,
    repeat: json['repeat'] as String?,
    nudge: json['nudge'] == true,
  );
  final String key, version, title;
  final bool linked, nudge;
  final String? day, dayEnd, remindWall, repeat;
}

class OwnerTodoList {
  const OwnerTodoList({
    required this.today,
    required this.zone,
    required this.todos,
  });
  factory OwnerTodoList.fromJson(Json json) => OwnerTodoList(
    today: json['today'] as String,
    zone: json['zone'] as String,
    todos: [
      for (final row in json['todos'] as List) OwnerTodo.fromJson(row as Json),
    ],
  );
  final String today, zone;
  final List<OwnerTodo> todos;
}
