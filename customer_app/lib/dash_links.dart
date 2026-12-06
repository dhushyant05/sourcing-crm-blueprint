import 'push.dart';

/// Same card keys the API returns in `cardLinks`, and the URL filters they open.
const dashFilters = {
  'openRequests': 'open',
  'awaitingAction': 'action',
  'quotesToReview': 'quotes',
  'ordersInProgress': 'orders',
  'shipments': 'ships',
};

const dashFilterLabels = {
  'open': 'Open requests',
  'action': 'Awaiting your action',
  'quotes': 'Quotes to review',
  'orders': 'Orders in progress',
  'ships': 'Shipments',
};

/// When the API says there is exactly one item, [target] is set and the card should open it.
/// Otherwise the card opens the list with [filter].
class CardNav {
  const CardNav({required this.filter, this.target});
  final String filter;
  final NotifTarget? target;
  bool get opensItem => target != null;
}

CardNav cardNav(Map? dashboard, String summaryKey) {
  final filter = dashFilters[summaryKey] ?? summaryKey;
  final links = dashboard?['cardLinks'];
  if (links is Map && links[summaryKey] is Map) {
    final row = links[summaryKey] as Map;
    return CardNav(filter: '${row['filter'] ?? filter}', target: _target(row['target']));
  }
  // Fallback when an older server has no cardLinks: one "action needed" row of the same kind.
  final summary = dashboard?['summary'];
  final count = summary is Map ? (summary[summaryKey] ?? 0) : 0;
  if (count == 1) {
    final kind = summaryKey == 'quotesToReview'
        ? 'QUOTE'
        : summaryKey == 'awaitingAction'
            ? null
            : null;
    final action = ((dashboard?['actionNeeded'] as List?) ?? []).whereType<Map>();
    final rows = kind == null ? action : action.where((a) => a['kind'] == kind);
    if (summaryKey == 'awaitingAction' && action.length == 1) {
      return CardNav(filter: filter, target: _target(action.first['target']));
    }
    if (kind != null && rows.length == 1) return CardNav(filter: filter, target: _target(rows.first['target']));
  }
  return CardNav(filter: filter);
}

bool requestMatchesFilter(Map r, String? filter) {
  if (filter == null || filter.isEmpty) return true;
  final closed = r['closed'] == true;
  final quotes = (r['quotesWaiting'] is num) ? (r['quotesWaiting'] as num).toInt() : int.tryParse('${r['quotesWaiting'] ?? 0}') ?? 0;
  final stage = '${r['stage'] ?? ''}';
  return switch (filter) {
    'open' => !closed,
    'quotes' || 'action' => quotes > 0,
    'orders' => stage == 'ORDER' || stage == 'SHIPPED',
    'ships' => stage == 'SHIPPED',
    _ => true,
  };
}

bool shippingMatchesFilter(Map r, String? filter) {
  if (filter == null || filter.isEmpty) return true;
  final waiting = r['quoteWaiting'] == true || r['canReply'] == true;
  final status = '${r['status'] ?? ''}';
  return switch (filter) {
    'action' => waiting,
    'ships' || 'open' => status != 'REJECTED' && status != 'CANCELLED' && status != 'DELIVERED',
    'quotes' || 'orders' => false,
    _ => true,
  };
}

NotifTarget? _target(Object? t) => t is Map ? NotifTarget.parse(t['kind'], t['id']) : null;
