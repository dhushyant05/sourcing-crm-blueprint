import 'package:flutter/material.dart';

import '../api.dart';
import '../dash_links.dart';
import '../format.dart';
import '../notifications.dart';
import '../push.dart';
import '../widgets.dart';

typedef OpenTarget = void Function(NotifTarget target);

NotifTarget? targetOf(Object? t) => t is Map ? NotifTarget.parse(t['kind'], t['id']) : null;

/// Customer dashboard (signed-in Home): summary cards, "Action needed", Source a product payment status and recent
/// activity. Everything comes from /api/portal/dashboard, scoped by the server to this customer's own records.
class DashboardPanel extends StatefulWidget {
  const DashboardPanel({super.key, required this.api, required this.onOpen, this.onCard, this.refresh = 0});
  final PortalApi api;
  final OpenTarget onOpen;
  /// Summary card: one item opens it, several open the filtered list.
  final void Function(CardNav nav)? onCard;
  /// Bump to reload (live updates, pull to refresh).
  final int refresh;
  @override
  State<DashboardPanel> createState() => _DashboardPanelState();
}

class _DashboardPanelState extends State<DashboardPanel> {
  Json? _d;
  bool _failed = false;
  @override
  void initState() { super.initState(); _load(); }
  @override
  void didUpdateWidget(DashboardPanel old) { super.didUpdateWidget(old); if (old.refresh != widget.refresh) _load(); }
  Future<void> _load() async {
    try { final d = await widget.api.dashboard(); if (mounted) setState(() { _d = d; _failed = false; }); }
    catch (_) { if (mounted) setState(() => _failed = true); }
  }

  @override
  Widget build(BuildContext context) {
    final d = _d;
    if (d == null) return _failed ? const SizedBox.shrink() : const Padding(padding: EdgeInsets.only(bottom: 12), child: SizedBox(height: 92, child: SeSkeletonList(rows: 1)));
    final s = (d['summary'] as Map?) ?? const {};
    final action = ((d['actionNeeded'] as List?) ?? []).cast<Json>();
    final activity = ((d['activity'] as List?) ?? []).cast<Json>();
    final premium = ((d['premium'] as List?) ?? []).cast<Json>();
    final muted = Theme.of(context).colorScheme.onSurfaceVariant;
    Widget card(String k, String key, String label, Object? n, IconData icon, Color c) => Padding(
          padding: const EdgeInsets.only(right: 8),
          child: Material(
            color: c.withValues(alpha: .08),
            borderRadius: BorderRadius.circular(16),
            child: InkWell(
              key: Key('dash-$k'),
              borderRadius: BorderRadius.circular(16),
              onTap: widget.onCard == null ? null : () => widget.onCard!(cardNav(d, key)),
              child: Container(
                width: 116, padding: const EdgeInsets.all(12),
                decoration: BoxDecoration(borderRadius: BorderRadius.circular(16), border: Border.all(color: c.withValues(alpha: .18))),
                child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                  Icon(icon, size: 18, color: c), const SizedBox(height: 6),
                  Text('${n ?? 0}', style: const TextStyle(fontSize: 22, fontWeight: FontWeight.w800)),
                  Text(label, maxLines: 2, style: TextStyle(fontSize: 11.5, color: muted, height: 1.2)),
                ]),
              ),
            ),
          ),
        );
    return Column(key: const Key('dashboard'), crossAxisAlignment: CrossAxisAlignment.stretch, children: [
      Text('Your dashboard', style: Theme.of(context).textTheme.titleMedium?.copyWith(fontWeight: FontWeight.w700)),
      const SizedBox(height: 8),
      SizedBox(height: 118, child: ListView(scrollDirection: Axis.horizontal, children: [
        card('open', 'openRequests', 'Open requests', s['openRequests'], Icons.inventory_2_outlined, brand),
        card('action', 'awaitingAction', 'Awaiting your action', s['awaitingAction'], Icons.pending_actions_outlined, accent),
        card('quotes', 'quotesToReview', 'Quotes to review', s['quotesToReview'], Icons.request_quote_outlined, const Color(0xFF7C3AED)),
        card('orders', 'ordersInProgress', 'Orders in progress', s['ordersInProgress'], Icons.precision_manufacturing_outlined, const Color(0xFF0E7490)),
        card('ships', 'shipments', 'Shipments', s['shipments'], Icons.local_shipping_outlined, success),
      ])),
      if (action.isNotEmpty) ...[
        const SizedBox(height: 12),
        Row(children: [const Icon(Icons.flag_outlined, size: 16, color: accent), const SizedBox(width: 6), Text('Action needed', style: Theme.of(context).textTheme.titleSmall?.copyWith(fontWeight: FontWeight.w700))]),
        for (final a in action.take(5)) Card(key: Key('dash-act-${a['kind']}-${a['reference']}'), margin: const EdgeInsets.only(top: 6), child: ListTile(
          dense: true, leading: const Icon(Icons.arrow_circle_right_outlined, color: accent),
          title: Text('${a['title']}', style: const TextStyle(fontWeight: FontWeight.w600)),
          subtitle: '${a['detail'] ?? ''}'.isEmpty ? null : Text('${a['detail']}', maxLines: 1, overflow: TextOverflow.ellipsis),
          trailing: const Icon(Icons.chevron_right),
          onTap: () { final t = targetOf(a['target']); if (t != null) widget.onOpen(t); })),
      ],
      if (premium.isNotEmpty) ...[
        const SizedBox(height: 12),
        Text('Source a product', style: Theme.of(context).textTheme.titleSmall?.copyWith(fontWeight: FontWeight.w700)),
        for (final p in premium.take(3)) Card(margin: const EdgeInsets.only(top: 6), child: ListTile(
          dense: true, title: Text('${p['reference']} · ${p['product']}', maxLines: 1, overflow: TextOverflow.ellipsis),
          subtitle: Text('${p['statusLabel'] ?? p['status']}'),
          trailing: Pill(payLabel['${p['paymentStatus']}'] ?? '${p['paymentStatus']}', color: payColor['${p['paymentStatus']}'] ?? brand),
          onTap: () => widget.onOpen(NotifTarget('premium', '${p['id']}')))),
      ],
      if (activity.isNotEmpty) ...[
        const SizedBox(height: 12),
        Text('Recent activity', style: Theme.of(context).textTheme.titleSmall?.copyWith(fontWeight: FontWeight.w700)),
        const SizedBox(height: 4),
        for (final e in activity.take(5)) InkWell(
          onTap: () { final t = targetOf(e['target']); if (t != null) widget.onOpen(t); },
          child: Padding(padding: const EdgeInsets.symmetric(vertical: 6), child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
            const Padding(padding: EdgeInsets.only(top: 5), child: Icon(Icons.circle, size: 8, color: brand)), const SizedBox(width: 10),
            Expanded(child: Text.rich(TextSpan(children: [
              if (e['reference'] != null) TextSpan(text: '${e['reference']}  ', style: const TextStyle(fontWeight: FontWeight.w600)),
              TextSpan(text: '${e['text']}'),
            ]), style: const TextStyle(fontSize: 13))),
            Text(when(e['at']), style: TextStyle(fontSize: 11, color: muted)),
          ]))),
      ],
      const SizedBox(height: 16),
      const Divider(height: 1),
      const SizedBox(height: 8),
    ]);
  }
}

const payLabel = {'PAID': 'Paid', 'FREE': 'Free', 'DUE': 'Payment due', 'REFUNDED': 'Refunded', 'CANCELLED': 'Cancelled'};
const payColor = {'PAID': success, 'FREE': brand, 'DUE': accent, 'REFUNDED': Color(0xFF64748B), 'CANCELLED': Color(0xFF64748B)};

IconData _icon(String t) => switch (t) {
      'QUOTE_READY' || 'QUOTE_REOPENED' => Icons.request_quote_outlined,
      'PREMIUM_RECEIPT' || 'PREMIUM_PAID' => Icons.receipt_long_outlined,
      'SUPPORT_REPLY' => Icons.chat_bubble_outline,
      'MANUFACTURER_SHARED' || 'PREMIUM_SHARED' => Icons.factory_outlined,
      'SHIPPED' || 'SHIP_UPDATE' || 'SHIP_QUOTE' => Icons.local_shipping_outlined,
      'ORDER_CONFIRMED' || 'ORDER_UPDATE' || 'DELIVERED' => Icons.precision_manufacturing_outlined,
      _ => Icons.notifications_none,
    };

/// Inbox → Alerts: the in-app notification list. Tapping one marks it read and opens its screen.
class NotificationsList extends StatelessWidget {
  const NotificationsList({super.key, required this.center, required this.onOpen, this.header = const []});
  final NotificationCenter center;
  final OpenTarget onOpen;
  final List<Widget> header;
  @override
  Widget build(BuildContext context) => ListenableBuilder(listenable: center, builder: (context, _) {
        final items = center.items;
        final muted = Theme.of(context).colorScheme.onSurfaceVariant;
        return RefreshIndicator(onRefresh: center.refresh, child: ListView(key: const Key('notif-list'), padding: const EdgeInsets.fromLTRB(12, 12, 12, 96), children: [
          ...header,
          Row(children: [
            Text('Notifications', style: Theme.of(context).textTheme.titleMedium?.copyWith(fontWeight: FontWeight.w700)),
            if (center.unread > 0) Padding(padding: const EdgeInsets.only(left: 8), child: Pill('${center.unread} new', color: accent)),
            const Spacer(),
            if (center.unread > 0) TextButton(key: const Key('notif-read-all'), onPressed: center.markAll, child: const Text('Mark all read')),
          ]),
          if (!center.loaded && center.error == null) const SizedBox(height: 200, child: SeSkeletonList(rows: 3))
          else if (center.error != null && items.isEmpty) ErrorRetry(center.error!, center.refresh)
          else if (items.isEmpty) const SeEmpty(icon: Icons.notifications_none, message: 'No notifications yet. We’ll let you know when a quote, payment or shipment needs you.')
          else for (final n in items) Card(
            key: Key('notif-${n['id']}'), elevation: 0,
            color: n['read'] == true ? null : brand.withValues(alpha: .07),
            margin: const EdgeInsets.only(top: 6),
            child: ListTile(
              leading: Stack(clipBehavior: Clip.none, children: [
                CircleAvatar(backgroundColor: brandContainer, foregroundColor: brandDark, child: Icon(_icon('${n['template']}'), size: 20)),
                if (n['read'] != true) const Positioned(right: -1, top: -1, child: CircleAvatar(radius: 5, backgroundColor: accent)),
              ]),
              title: Text('${n['title']}', style: TextStyle(fontWeight: n['read'] == true ? FontWeight.w500 : FontWeight.w700)),
              subtitle: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                Text('${n['body']}', maxLines: 3, overflow: TextOverflow.ellipsis),
                const SizedBox(height: 2),
                Text(when(n['createdAt']), style: TextStyle(fontSize: 11, color: muted)),
              ]),
              onTap: () { center.markRead('${n['id']}'); final t = targetOf(n['target']); if (t != null) onOpen(t); },
            )),
        ]));
      });
}

/// Manufacturer details the Source Easy team chose to share for this request (only present when shared).
class ManufacturerCard extends StatelessWidget {
  const ManufacturerCard(this.m, {super.key});
  final Object? m;
  @override
  Widget build(BuildContext context) {
    final d = m is Map ? ((m as Map)['details'] as List? ?? const []) : const [];
    if (d.isEmpty) return const SizedBox.shrink();
    return Card(key: const Key('manufacturer-card'), elevation: 0, color: success.withValues(alpha: .08), margin: const EdgeInsets.only(top: 16),
      child: Padding(padding: const EdgeInsets.all(16), child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
        const Row(children: [Icon(Icons.factory_outlined, size: 18, color: success), SizedBox(width: 6), Text('Manufacturer details', style: TextStyle(fontWeight: FontWeight.w700))]),
        const SizedBox(height: 6),
        for (final x in d) if (x is Map) Padding(padding: const EdgeInsets.symmetric(vertical: 2), child: SelectableText('${x['label']}: ${x['value']}')),
        if ((m as Map)['sharedAt'] != null) Padding(padding: const EdgeInsets.only(top: 4), child: Text('Shared by Source Easy ${when((m as Map)['sharedAt'])}', style: TextStyle(fontSize: 12, color: Theme.of(context).colorScheme.onSurfaceVariant))),
      ])));
  }
}
