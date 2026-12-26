import 'dart:convert';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../app/providers.dart';
import '../contract/app_contract.dart';
import '../data/hub_client.dart';

/// v0.4.0 事项列表条目（对应 /api/app/matters）。
class AppMatterSummary {
  const AppMatterSummary({
    required this.id,
    required this.title,
    required this.status,
    required this.originKind,
    required this.updatedAt,
    this.summary = '',
    this.projectId = '',
    this.draftCount = 0,
    this.staleDraftCount = 0,
    this.staleProposalIds = const [],
    this.intentPreview = '',
  });

  final int id;
  final String title;
  final String status; // open | waiting_user | waiting_others | done | dropped
  final String originKind;
  final String updatedAt;
  final String summary;
  final String projectId;
  final int draftCount;
  final int staleDraftCount;
  final List<String> staleProposalIds;
  final String intentPreview;

  bool get hasStaleDraft => staleDraftCount > 0 || staleProposalIds.isNotEmpty;
  bool get isClosed => status == 'done' || status == 'dropped';

  factory AppMatterSummary.fromJson(Json json) {
    final rawStaleIds = json['stale_proposal_ids'] as List<Object?>? ?? const [];
    return AppMatterSummary(
      id: (json['id'] as num?)?.toInt() ?? 0,
      title: (json['title'] as String? ?? '').trim(),
      status: (json['status'] as String? ?? 'open').trim(),
      originKind: (json['origin_kind'] as String? ?? '').trim(),
      updatedAt: (json['updated_at'] as String? ?? '').trim(),
      summary: (json['summary'] as String? ?? '').trim(),
      projectId: (json['project_id'] as String? ?? '').trim(),
      draftCount: (json['draft_count'] as num?)?.toInt() ?? 0,
      staleDraftCount: (json['stale_draft_count'] as num?)?.toInt() ?? 0,
      staleProposalIds: [
        for (final item in rawStaleIds)
          if (item is String && item.trim().isNotEmpty) item.trim(),
      ],
      intentPreview: (json['intent_preview'] as String? ?? '').trim(),
    );
  }
}

class AppMatterDraft {
  const AppMatterDraft({
    required this.entityType,
    required this.entityId,
    required this.status,
    required this.content,
    required this.targetLabel,
    required this.stale,
    this.staleReason = '',
    this.sendable = false,
  });

  final String entityType;
  final String entityId;
  final String status;
  final String content;
  final String targetLabel;
  final bool stale;
  final String staleReason;
  final bool sendable;

  factory AppMatterDraft.fromJson(Json json) => AppMatterDraft(
        entityType: (json['entity_type'] as String? ?? '').trim(),
        entityId: (json['entity_id'] as String? ?? '').trim(),
        status: (json['status'] as String? ?? '').trim(),
        content: (json['content'] as String? ?? '').trim(),
        targetLabel: (json['target_label'] as String? ?? '').trim(),
        stale: json['stale'] == true,
        staleReason: (json['stale_reason'] as String? ?? '').trim(),
        sendable: json['sendable'] == true,
      );
}

class AppMatterIntent {
  const AppMatterIntent({
    required this.id,
    required this.kind,
    required this.rawQuote,
    required this.createdAt,
  });

  final int id;
  final String kind;
  final String rawQuote;
  final String createdAt;

  factory AppMatterIntent.fromJson(Json json) => AppMatterIntent(
        id: (json['id'] as num?)?.toInt() ?? 0,
        kind: (json['kind'] as String? ?? '').trim(),
        rawQuote: (json['raw_quote'] as String? ?? '').trim(),
        createdAt: (json['created_at'] as String? ?? '').trim(),
      );
}

class AppMatterEvent {
  const AppMatterEvent({
    required this.id,
    required this.kind,
    required this.createdAt,
    this.payload = const {},
  });

  final int id;
  final String kind;
  final String createdAt;
  final Map<String, Object?> payload;

  bool get isOwnerProgress => kind == 'owner_progress' || kind == 'owner_replied';
  String get ownerProgressText => (payload['text'] as String? ?? '').trim();
  bool get isFactNoticeSent => kind == 'fact_notice_sent';
  bool get isFactNoticeCorrected => kind == 'fact_notice_corrected';
  String get factNoticeText => (payload['text'] as String? ?? '').trim();
  String get factNoticeProposalId => (payload['proposal_id'] as String? ?? '').trim();

  factory AppMatterEvent.fromJson(Json json) {
    Map<String, Object?> parsed = const {};
    final rawPayload = json['payload'] ?? json['payload_json'];
    if (rawPayload is Map<String, Object?>) {
      parsed = rawPayload;
    } else if (rawPayload is String && rawPayload.trim().isNotEmpty) {
      try {
        final decoded = jsonDecode(rawPayload);
        if (decoded is Map<String, Object?>) parsed = decoded;
      } catch (_) {}
    }
    return AppMatterEvent(
      id: (json['id'] as num?)?.toInt() ?? 0,
      kind: (json['kind'] as String? ?? '').trim(),
      createdAt: (json['created_at'] as String? ?? '').trim(),
      payload: parsed,
    );
  }
}

class AppMatterDetail {
  const AppMatterDetail({
    required this.summary,
    required this.intents,
    required this.drafts,
    this.events = const [],
  });

  final AppMatterSummary summary;
  final List<AppMatterIntent> intents;
  final List<AppMatterDraft> drafts;
  final List<AppMatterEvent> events;

  factory AppMatterDetail.fromJson(Json json) {
    final rawMatter = (json['matter'] as Map<String, Object?>?) ?? json;
    final rawIntents = (rawMatter['intents'] as List<Object?>? ?? const []);
    final rawDrafts = (rawMatter['drafts'] as List<Object?>? ?? const []);
    final rawEvents = (rawMatter['events'] as List<Object?>? ?? const []);
    return AppMatterDetail(
      summary: AppMatterSummary.fromJson(rawMatter),
      intents: [
        for (final item in rawIntents)
          if (item is Map<String, Object?>) AppMatterIntent.fromJson(item),
      ],
      drafts: [
        for (final item in rawDrafts)
          if (item is Map<String, Object?>) AppMatterDraft.fromJson(item),
      ],
      events: [
        for (final item in rawEvents)
          if (item is Map<String, Object?>) AppMatterEvent.fromJson(item),
      ],
    );
  }
}

abstract interface class MatterApi {
  Future<List<AppMatterSummary>> listMatters({bool includeClosed = true});
  Future<AppMatterDetail> readMatter(int id);
  Future<void> amendMatter(int id, String text);
  Future<void> setMatterStatus(int id, String status, {String reason = ''});
  Future<void> voidMatterDraft(int id, String entityType, String entityId, {String reason = ''});
  Future<void> correctFactNotice(int id, String proposalId, {String note = ''});
}

class HubMatterApi implements MatterApi {
  HubMatterApi(this._client);
  final HubClient _client;

  @override
  Future<List<AppMatterSummary>> listMatters({bool includeClosed = true}) async {
    final res = await _client.getJson('/api/app/matters', query: includeClosed ? {'all': '1'} : null);
    final raw = res['matters'] as List<Object?>? ?? const [];
    return [
      for (final item in raw)
        if (item is Map<String, Object?>) AppMatterSummary.fromJson(item),
    ];
  }

  @override
  Future<AppMatterDetail> readMatter(int id) async {
    final res = await _client.getJson('/api/app/matters/$id');
    return AppMatterDetail.fromJson(res);
  }

  @override
  Future<void> amendMatter(int id, String text) async {
    await _client.postJson('/api/app/matters/$id/amend', {'text': text});
  }

  @override
  Future<void> setMatterStatus(int id, String status, {String reason = ''}) async {
    await _client.postJson('/api/app/matters/$id/status', {
      'status': status,
      if (reason.isNotEmpty) 'reason': reason,
    });
  }

  @override
  Future<void> voidMatterDraft(int id, String entityType, String entityId, {String reason = ''}) async {
    await _client.postJson('/api/app/matters/$id/drafts/void', {
      'entity_type': entityType,
      'entity_id': entityId,
      if (reason.isNotEmpty) 'reason': reason,
    });
  }

  @override
  Future<void> correctFactNotice(int id, String proposalId, {String note = ''}) async {
    await _client.postJson('/api/app/matters/$id/fact-notice/correct', {
      'proposal_id': proposalId,
      if (note.trim().isNotEmpty) 'note': note.trim(),
    });
  }
}

final matterApiProvider = Provider<MatterApi?>((ref) {
  if (demoMode) return null;
  final connection = ref.watch(hubConnectionProvider);
  if (connection == null) return null;
  final client = HubClient(connection);
  ref.onDispose(client.close);
  return HubMatterApi(client);
});

/// 单条代发事实类告知记录（用于主对话流和事项时间线展示「已代发：原文」与纠正入口）。
class FactNoticeEntry {
  const FactNoticeEntry({
    required this.matterId,
    required this.proposalId,
    required this.text,
    required this.at,
    this.corrected = false,
  });

  final int matterId;
  final String proposalId;
  final String text;
  final DateTime at;
  final bool corrected;
}

class MatterListState {
  const MatterListState({
    this.matters = const [],
    this.factNotices = const [],
    this.loading = false,
    this.supported = true,
    this.error,
  });

  /// 这台玄武有没有事项和待办；没有就收起入口。
  final bool supported;
  final List<AppMatterSummary> matters;
  final List<FactNoticeEntry> factNotices;
  final bool loading;
  final Object? error;

  int get staleCount => matters.where((m) => !m.isClosed && m.hasStaleDraft).length;

  Set<String> get staleProposalIds => {
        for (final m in matters)
          if (!m.isClosed) ...m.staleProposalIds,
      };

  /// 判断一张信息流卡片是否关联了已过期的草稿（主 Pi 正在重写，前端锁定发送）。
  bool isCardStale(AppCard card) {
    final stale = staleProposalIds;
    if (stale.isEmpty) return false;
    if (card.subject.type == SubjectType.actionProposal && stale.contains(card.subject.id)) {
      return true;
    }
    if (card.id.startsWith('proposal:') && stale.contains(card.id.substring('proposal:'.length))) {
      return true;
    }
    return false;
  }
}

class MatterListController extends Notifier<MatterListState> {
  @override
  MatterListState build() {
    final api = ref.watch(matterApiProvider);
    if (api == null) return const MatterListState();
    Future.microtask(refresh);
    return const MatterListState(loading: true);
  }

  Future<void> refresh() async {
    final api = ref.read(matterApiProvider);
    if (api == null) return;
    try {
      final list = await api.listMatters(includeClosed: true);
      final notices = await _collectRecentFactNotices(api, list);
      state = MatterListState(matters: list, factNotices: notices, loading: false);
    } catch (error) {
      // hub 没有 /api/app/matters 时优雅降级为空列表，不阻塞主信息流。
      if (error is HubRequestFailed && error.status == 404) {
        state = const MatterListState(supported: false);
        return;
      }
      state = MatterListState(
        matters: state.matters,
        factNotices: state.factNotices,
        loading: false,
        error: error,
      );
    }
  }

  Future<List<FactNoticeEntry>> _collectRecentFactNotices(MatterApi api, List<AppMatterSummary> list) async {
    final candidates = list.take(8).toList();
    if (candidates.isEmpty) return const [];
    final results = await Future.wait(
      candidates.map((m) async {
        try {
          return await api.readMatter(m.id);
        } catch (_) {
          return null;
        }
      }),
    );
    final entries = <FactNoticeEntry>[];
    for (final detail in results) {
      if (detail == null) continue;
      final correctedIds = {
        for (final ev in detail.events)
          if (ev.isFactNoticeCorrected && ev.factNoticeProposalId.isNotEmpty) ev.factNoticeProposalId,
      };
      for (final ev in detail.events) {
        if (!ev.isFactNoticeSent || ev.factNoticeText.isEmpty) continue;
        final at = DateTime.tryParse(ev.createdAt) ?? DateTime.now();
        entries.add(FactNoticeEntry(
          matterId: detail.summary.id,
          proposalId: ev.factNoticeProposalId,
          text: ev.factNoticeText,
          at: at,
          corrected: correctedIds.contains(ev.factNoticeProposalId),
        ));
      }
    }
    entries.sort((a, b) => a.at.compareTo(b.at));
    return entries;
  }

  Future<void> amend(int id, String text) async {
    final api = ref.read(matterApiProvider);
    if (api == null) return;
    await api.amendMatter(id, text);
    await refresh();
  }

  Future<void> setStatus(int id, String status, {String reason = ''}) async {
    final api = ref.read(matterApiProvider);
    if (api == null) return;
    await api.setMatterStatus(id, status, reason: reason);
    await refresh();
  }

  Future<void> correctFactNotice(int id, String proposalId, {String note = ''}) async {
    final api = ref.read(matterApiProvider);
    if (api == null) return;
    await api.correctFactNotice(id, proposalId, note: note);
    await refresh();
  }
}

final matterListControllerProvider =
    NotifierProvider<MatterListController, MatterListState>(MatterListController.new);
