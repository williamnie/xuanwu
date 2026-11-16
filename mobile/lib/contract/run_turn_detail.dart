import 'app_contract.dart';

class RunTurnDetail {
  const RunTurnDetail(this.json);
  factory RunTurnDetail.fromJson(Json json) => RunTurnDetail(json);
  final Json json;
  bool get available => json['available'] == true;
  String get message => json['message'] as String? ?? '完整过程现在读不到';
  List<Json> get items => (json['items'] as List? ?? [])
      .map((item) => Map<String, Object?>.from(item as Map))
      .toList();
  Json toJson() => json;
}
