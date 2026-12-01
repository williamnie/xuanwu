import 'app_contract.dart';
import '../l10n/l10n.dart';

class RunTurnDetail {
  const RunTurnDetail(this.json);
  factory RunTurnDetail.fromJson(Json json) => RunTurnDetail(json);
  final Json json;
  bool get available => json['available'] == true;
  String get message => json['message'] as String? ?? tr('m.contract.run_turn_detail.1');
  List<Json> get items => (json['items'] as List? ?? [])
      .map((item) => Map<String, Object?>.from(item as Map))
      .toList();
  Json toJson() => json;
}
