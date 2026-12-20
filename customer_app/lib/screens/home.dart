import 'dart:async';
import 'dart:typed_data';

import 'package:flutter/material.dart';

import '../api.dart';
import '../background_alerts.dart';
import '../dash_links.dart';
import '../draggable_bubble.dart';
import '../greetings.dart';
import '../notifications.dart';
import '../push.dart';
import '../session.dart';
import '../widgets.dart';
import 'alerts.dart';
import 'auth.dart';
import 'inbox.dart';
import 'requests.dart';
import 'shipping.dart';
import 'drop_ship.dart';
import 'marketplace.dart';
import 'premium.dart';
import 'support_chat.dart';

class HomeScreen extends StatefulWidget {
  const HomeScreen({super.key, required this.session, this.live = true, this.local});
  final Session session;
  /// Phone notifications for new in-app alerts (native channel by default; faked in tests).
  final LocalNotifier? local;
  /// Live updates (SSE); off in widget tests.
  final bool live;
  @override
  State<HomeScreen> createState() => _HomeScreenState();
}

class _HomeScreenState extends State<HomeScreen> with WidgetsBindingObserver {
  PortalApi get api => widget.session.api;
  int _tab = 0;
  String? _listFilter;
  List<Json>? _reqs, _ships;
  Json? _premium;
  String? _err;
  final _changes = StreamController<String>.broadcast();
  Completer<void>? _stop;
  bool _disposed = false;
  int _dash = 0;
  ({bool right, double y})? _bubbleAt;
  static const _bubbleKey = 'chat_bubble_pos_v1';
  late final NotificationCenter _notif = NotificationCenter(api, store: widget.session.store,
      local: widget.local ?? (widget.live ? NativeLocalNotifier() : null),
      pushActive: () => widget.session.push?.status == PushStatus.registered,
      suppress: (n) => _chatOpen && n['template'] == 'SUPPORT_REPLY');
  bool _chatOpen = false;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    _refresh();
    _notif.start();
    _loadBubble();
    if (widget.live) { _liveLoop(); _takeTapped(); _startPresence(); }
    final push = widget.session.push;
    if (push != null) {
      push.onOpen = _openReference;
      push.onTarget = openTarget;
      _pushSub = push.foreground.listen((_) { _refresh(); _notif.refresh(); });
      unawaited(push.start(api).then((st) async {
        // Firebase push (when configured) already draws the alerts: tell the background job not to ring them a second time.
        try { if (st == PushStatus.registered) { await widget.session.store.write(bgFcmKey, '1'); } else { await widget.session.store.delete(bgFcmKey); } } catch (_) {}
      }));
    }
    if (widget.live) unawaited(_askNotifications());
  }

  /// Android 13+: one friendly explanation first, then the system permission dialog (never nags again).
  Future<void> _askNotifications() async {
    final perm = NotificationPermission(widget.session.store);
    if (await NotificationPermission.enabled() || await perm.alreadyAsked()) return;
    await Future<void>.delayed(const Duration(seconds: 2));
    if (!mounted) return;
    final ok = await showDialog<bool>(context: context, builder: (c) => AlertDialog(
      key: const Key('notif-permission-dialog'),
      title: const Text('Get alerts on your phone?'),
      content: const Text('Allow notifications and we will tell you as soon as a quote is ready, an order is confirmed or a shipment moves, even when the app is closed.'),
      actions: [
        TextButton(onPressed: () => Navigator.pop(c, false), child: const Text('Not now')),
        FilledButton(key: const Key('notif-permission-allow'), onPressed: () => Navigator.pop(c, true), child: const Text('Allow')),
      ],
    ));
    await perm.markAsked();
    if (ok == true) await NotificationPermission.request();
  }

  StreamSubscription<Object?>? _pushSub;

  Future<void> _loadBubble() async {
    try {
      final v = await widget.session.store.read(_bubbleKey);
      final p = v?.split(',');
      if (p != null && p.length == 2 && mounted) setState(() => _bubbleAt = (right: p[0] == 'r', y: double.tryParse(p[1]) ?? 1));
    } catch (_) {}
  }

  Future<void> _takeTapped() async {
    final t = await (widget.local ?? NativeLocalNotifier()).takeTapped();
    if (t != null && mounted) openTarget(t);
  }

  /// Deep link from a notification (in-app list, phone notification or push) to the right screen.
  void _openCard(CardNav nav) {
    if (nav.opensItem && nav.target != null) { openTarget(nav.target!); return; }
    setState(() { _listFilter = nav.filter; _tab = nav.filter == 'ships' ? 2 : 1; });
  }

  Future<void> openTarget(NotifTarget t) async {
    if (!mounted) return;
    switch (t.kind) {
      case 'request': setState(() => _tab = 1); await _open(RequestDetailScreen(api: api, id: t.id!, changes: _changes.stream));
      case 'shipping': setState(() => _tab = 2); await _open(ShippingDetailScreen(api: api, id: t.id!, changes: _changes.stream));
      case 'premium': await _open(PremiumDetailScreen(api: api, id: t.id!));
      case 'support': await _openSupportScreen();
      default: setState(() => _tab = 0);
    }
  }

  /// Notification tap: opens the record only if it is in this customer's own lists (the server checks again).
  Future<void> _openReference(String ref) async {
    if (_reqs == null || _ships == null) await _refresh();
    if (!mounted) return;
    final r = (_reqs ?? []).where((x) => x['reference'] == ref).firstOrNull;
    final s = (_ships ?? []).where((x) => x['reference'] == ref).firstOrNull;
    if (r != null) { setState(() => _tab = 1); await _open(RequestDetailScreen(api: api, id: '${r['id']}', changes: _changes.stream)); }
    else if (s != null) { setState(() => _tab = 2); await _open(ShippingDetailScreen(api: api, id: '${s['id']}', changes: _changes.stream)); }
  }

  @override
  void dispose() {
    _disposed = true;
    _presenceTimer?.cancel();
    _pushSub?.cancel();
    if (widget.session.push?.onOpen == _openReference) widget.session.push?.onOpen = null;
    if (widget.session.push?.onTarget == openTarget) widget.session.push?.onTarget = null;
    _notif.dispose();
    _stop?.complete();
    _changes.close();
    WidgetsBinding.instance.removeObserver(this);
    super.dispose();
  }

  // The support desk can see this customer as Online while the app is open (heartbeat every 30 s, only in the foreground).
  Timer? _presenceTimer;
  void _startPresence() {
    _presenceTimer?.cancel();
    void beat() { if (!_disposed && api.token != null) unawaited(api.presenceHeartbeat().catchError((_) {})); }
    beat();
    _presenceTimer = Timer.periodic(const Duration(seconds: 30), (_) => beat());
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState s) {
    if (widget.live) {
      if (s == AppLifecycleState.resumed) { _startPresence(); } else { _presenceTimer?.cancel(); _presenceTimer = null; }
    }
    if (s != AppLifecycleState.resumed) return;
    _refresh(); _notif.refresh();
    if (widget.live) _takeTapped();
  }

  Future<void> _liveLoop() async {
    while (!_disposed && api.token != null) {
      _stop = Completer<void>();
      try {
        await api.stream((id, type) {
          if (type == 'notification') { _notif.refresh(); return; }
          if (type == 'presence') { deskSignal.value++; return; }
          _changes.add(id); _refresh();
        }, cancel: _stop!.future);
      } catch (_) {}
      if (_disposed) return;
      await Future<void>.delayed(const Duration(seconds: 5));
    }
  }

  Future<void> _refresh() async {
    try {
      final r = await Future.wait([api.requests(), api.shippingList(), api.premiumPublic().catchError((_) => <String, dynamic>{})]);
      if (mounted) setState(() { _reqs = r[0] as List<Json>; _ships = r[1] as List<Json>; _premium = r[2] as Json; _err = null; _dash++; });
    } on PortalError catch (e) {
      if (mounted) setState(() => _err = e.message);
    } catch (_) {
      if (mounted) setState(() => _err = 'Could not reach Source Easy. Pull down to try again.');
    }
  }

  Future<void> _openChat() async {
    // Opening the chat reads its replies: clear their alerts so the bubble badge resets.
    for (final n in _notif.items.where((n) => n['read'] != true && n['template'] == 'SUPPORT_REPLY').toList()) { unawaited(_notif.markRead('${n['id']}')); }
    await _openSupportScreen();
  }

  Future<void> _openSupportScreen() async {
    _chatOpen = true;
    try { await _open(SupportChatScreen(api: api, signedIn: true, source: 'app')); } finally { _chatOpen = false; }
  }

  Future<void> _open(Widget w) async {
    await Navigator.of(context).push(MaterialPageRoute<Object?>(builder: (_) => w));
    _refresh();
  }


  Map<String, dynamic>? _svc(String key) {
    final services = _premium?['services'];
    if (services is Map && services[key] is Map) return Map<String, dynamic>.from(services[key] as Map);
    if (key == 'FIND_SUPPLIER') return _premium;
    return null;
  }

  List<Widget> _premiumTiles() {
    Widget tile(String key, String title, String paidSub, IconData icon, {Key? widgetKey}) {
      final s = _svc(key);
      final free = s?['billingMode'] != 'paid';
      final opening = s?['paymentsOpeningSoon'] == true;
      final promo = '${s?['promo'] ?? (opening ? 'Payments opening soon — this request is free for now' : 'Premium · Free for a limited time')}';
      return Card(key: widgetKey, color: accent.withValues(alpha: .08), elevation: 0, child: ListTile(
        leading: Icon(icon, color: accent),
        title: Text(free && !opening ? '$title · Free' : title, style: const TextStyle(fontWeight: FontWeight.w600)),
        subtitle: Text(free ? (opening ? promo : '$promo — raise a request, no payment today') : paidSub),
        trailing: const Icon(Icons.chevron_right),
        onTap: () => _open(PremiumListScreen(api: api)),
      ));
    }
    return [
      tile('SOURCE_PRODUCT', 'Source a product — ₹999', 'We source and procure the product, then quote it through the usual order flow', Icons.inventory_2_outlined, widgetKey: const Key('premium-source-entry')),
    ];
  }

  Widget _list(List<Json>? items, Widget Function(Json) tile, String empty, {List<Widget> header = const []}) {
    final filter = _listFilter;
    final shown = items == null || filter == null ? items
        : items.where((r) => _tab == 2 ? shippingMatchesFilter(r, filter) : requestMatchesFilter(r, filter)).toList();
    final emptyMsg = filter != null ? 'No ${(dashFilterLabels[filter] ?? filter).toLowerCase()} right now.' : empty;
    return RefreshIndicator(
        onRefresh: _refresh,
        child: ListView(padding: const EdgeInsets.fromLTRB(12, 12, 12, 96), children: [
          ...header,
          if (_tab == 1) GreetingBanner(api: api, store: widget.session.store),
          if (_tab == 1 && filter == null) ..._premiumTiles(),
          if (filter != null) Padding(
            padding: const EdgeInsets.only(bottom: 8),
            child: Align(alignment: Alignment.centerLeft, child: InputChip(
              key: const Key('dash-filter-chip'),
              label: Text(dashFilterLabels[filter] ?? filter),
              deleteIcon: const Icon(Icons.close, size: 18, key: Key('dash-filter-clear')),
              onDeleted: () => setState(() => _listFilter = null),
            )),
          ),
          if (_err != null && shown == null) ErrorRetry(_err!, _refresh)
          else if (shown == null) const SizedBox(height: 240, child: SeSkeletonList(rows: 4))
          else if (shown.isEmpty) SeEmpty(icon: Icons.inbox_outlined, message: emptyMsg)
          else ...shown.map(tile),
        ]),
      );
  }

  @override
  Widget build(BuildContext context) {
    final me = widget.session.me ?? const {};
    final waiting = (_reqs ?? []).where((r) => (r['quotesWaiting'] ?? 0) > 0).length + (_ships ?? []).where((r) => r['quoteWaiting'] == true || r['canReply'] == true).length;
    return Scaffold(
      appBar: AppBar(
        title: Row(children: [Image.asset('assets/brand/mark.png', height: 28), const SizedBox(width: 8), const Text('Source Easy')]),
        actions: [PopupMenuButton<String>(key: const Key('account-menu'), tooltip: 'Account', icon: const Icon(Icons.account_circle_outlined), onSelected: (v) async {
          if (v == 'pw') await _open(ChangePasswordScreen(session: widget.session, forced: false));
          if (v == 'out') await widget.session.signOut();
        }, itemBuilder: (_) => [
          PopupMenuItem(enabled: false, child: Text('${me['company'] ?? me['name'] ?? ''}')),
          const PopupMenuItem(value: 'pw', child: Text('Change password')),
          const PopupMenuItem(key: Key('sign-out'), value: 'out', child: Text('Sign out')),
        ])],
      ),
      body: Stack(children: [IndexedStack(index: _tab, children: [
        MarketplaceTab(api: api, signedIn: true, onRefresh: _refresh, header: DashboardPanel(api: api, refresh: _dash, onOpen: openTarget, onCard: _openCard)),
        _list(_reqs, (r) => RequestTile(r, onTap: () => _open(RequestDetailScreen(api: api, id: '${r['id']}', changes: _changes.stream))), 'No requests yet. Tap “New request” to tell us what you need.'),
        _list(_ships, (r) => ShippingTile(r, onTap: () => _open(ShippingDetailScreen(api: api, id: '${r['id']}', changes: _changes.stream))), 'No shipping requests yet.', header: const [TrackzyShippingHeader()]),
        NotificationsList(center: _notif, onOpen: openTarget, header: [
          Card(margin: const EdgeInsets.only(bottom: 4), child: ListTile(
            key: const Key('fab-chat'),
            leading: const CircleAvatar(backgroundColor: brandContainer, foregroundColor: brandDark, child: Icon(Icons.chat_bubble_outline)),
            title: const Text('Chat with support', style: TextStyle(fontWeight: FontWeight.w600)),
            subtitle: const Text('Ask a question — we usually reply quickly'),
            trailing: const Icon(Icons.chevron_right),
            onTap: _openChat,
          )),
          Card(margin: const EdgeInsets.only(bottom: 12), child: ListTile(
            key: const Key('alert-settings'),
            leading: const Icon(Icons.tune),
            title: const Text('Alert settings', style: TextStyle(fontWeight: FontWeight.w600)),
            subtitle: const Text('Email and phone notifications'),
            trailing: const Icon(Icons.chevron_right),
            onTap: () => _open(Scaffold(appBar: AppBar(title: const Text('Alert settings')), body: AlertsScreen(api: api, push: widget.session.push))),
          )),
        ]),
      ]),
        // Floating chat bubble: drag anywhere, snaps to the nearest edge, keeps clear of the "New request" button.
        Positioned.fill(child: ListenableBuilder(listenable: _notif, builder: (_, _) => DraggableChatBubble(
          tooltip: 'Chat with support', onTap: _openChat, badge: _notif.supportUnread, initial: _bubbleAt,
          bottomReserve: (_tab == 1 || _tab == 2) ? 88 : 16,
          onMoved: (right, y) { _bubbleAt = (right: right, y: y); widget.session.store.write(_bubbleKey, '${right ? 'r' : 'l'},${y.toStringAsFixed(3)}'); },
        ))),
        // In-app banner: Android often hides the heads-up while this app is in front, so a visible pop-up still appears (Open goes to the alert).
        Positioned(left: 12, right: 12, top: 8, child: ListenableBuilder(listenable: _notif, builder: (_, _) {
          if (_notif.toasts.isEmpty) return const SizedBox.shrink();
          return Column(children: [
            for (final n in _notif.toasts)
              _AlertToast(
                key: ValueKey('${n['id']}'),
                title: n['template'] == 'SUPPORT_REPLY' ? 'Source Easy support' : '${n['title'] ?? 'Source Easy'}',
                body: '${n['body'] ?? ''}',
                onOpen: () {
                  final id = '${n['id']}';
                  _notif.dismissToast(id);
                  unawaited(_notif.markRead(id));
                  final t = n['target'] is Map ? NotifTarget.parse((n['target'] as Map)['kind'], (n['target'] as Map)['id']) : null;
                  if (t != null) unawaited(openTarget(t));
                },
                onClose: () => _notif.dismissToast('${n['id']}'),
              ),
          ]);
        })),
      ]),
      floatingActionButton: (_tab == 1 || _tab == 2)
          ? FloatingActionButton.extended(key: const Key('fab-new'), icon: const Icon(Icons.add), label: Text(_tab == 1 ? 'New request' : 'Ship goods'),
          onPressed: () => _open(_tab == 1 ? NewRequestScreen(api: api) : NewShippingScreen(api: api)))
          : null,
      bottomNavigationBar: NavigationBar(selectedIndex: _tab, onDestinationSelected: (i) => setState(() => _tab = i), destinations: [
        const NavigationDestination(icon: Icon(Icons.home_outlined), selectedIcon: Icon(Icons.home), label: 'Home'),
        NavigationDestination(icon: Badge(isLabelVisible: waiting > 0, label: Text('$waiting'), child: const Icon(Icons.inventory_2_outlined)), selectedIcon: const Icon(Icons.inventory_2), label: 'Requests'),
        const NavigationDestination(icon: Icon(Icons.local_shipping_outlined), selectedIcon: Icon(Icons.local_shipping), label: 'Shipping'),
        NavigationDestination(key: const Key('nav-inbox'), icon: ListenableBuilder(listenable: _notif, builder: (_, _) => Badge(isLabelVisible: _notif.unread > 0, label: Text('${_notif.unread}'), child: const Icon(Icons.inbox_outlined))),
            selectedIcon: const Icon(Icons.inbox), label: 'Inbox'),
      ]),
    );
  }
}

/// Home greeting (APP surface): text-only presets or uploaded artwork, closeable per version, expires on time.
class GreetingBanner extends StatefulWidget {
  const GreetingBanner({super.key, required this.api, required this.store, this.now});
  final PortalApi api;
  final KeyValue store;
  final DateTime Function()? now;
  @override
  State<GreetingBanner> createState() => _GreetingBannerState();
}

class _GreetingBannerState extends State<GreetingBanner> {
  late final cache = GreetingCache(widget.store, now: widget.now);
  Json? _g;
  Uint8List? _img;
  Timer? _tick;
  List<Json> _feed = [];
  @override
  void initState() {
    super.initState();
    _load();
    _tick = Timer.periodic(const Duration(minutes: 1), (_) => _pick()); // drop a greeting the minute it expires
  }

  @override
  void dispose() { _tick?.cancel(); super.dispose(); }
  Future<void> _load() async {
    _feed = await cache.cached();
    await _pick();
    try { _feed = await widget.api.greetings(); await cache.save(_feed); await _pick(); } catch (_) {}
  }

  Future<void> _pick() async {
    final g = await cache.pick(_feed);
    if (!mounted) return;
    if (g?['id'] != _g?['id'] || g?['version'] != _g?['version']) {
      Uint8List? img;
      final path = (g?['imageMobile'] ?? g?['imageDesktop']) as String?;
      if (path != null) { try { img = Uint8List.fromList(await widget.api.bytes(path)); } catch (_) {} }
      if (!mounted) return;
      setState(() { _g = g; _img = img; });
    }
  }

  static const themes = {'BRAND': [Color(0xFF1B7AAB), Color(0xFF6CC04A)], 'GOLD': [Color(0xFFF59E0B), Color(0xFFEA580C)], 'NIGHT': [Color(0xFF111827), Color(0xFF312E81)], 'ROSE': [Color(0xFFF43F5E), Color(0xFFC026D3)]};
  @override
  Widget build(BuildContext context) {
    final g = _g;
    if (g == null || (g['layout'] == 'IMAGE' && _img == null)) return const SizedBox.shrink();
    final colors = themes[g['theme']] ?? themes['BRAND']!;
    final pic = _img == null ? null : Image.memory(_img!, fit: BoxFit.cover, semanticLabel: '${g['alt'] ?? ''}', width: double.infinity);
    final text = Column(crossAxisAlignment: g['layout'] == 'FESTIVE' ? CrossAxisAlignment.center : CrossAxisAlignment.start, mainAxisSize: MainAxisSize.min, children: [
      if (g['heading'] != null) Text('${g['heading']}', textAlign: g['layout'] == 'FESTIVE' ? TextAlign.center : TextAlign.start,
          style: TextStyle(color: Colors.white, fontWeight: FontWeight.w700, fontSize: g['layout'] == 'MINIMAL' ? 15 : 22)),
      if (g['message'] != null) Padding(padding: const EdgeInsets.only(top: 4), child: Text('${g['message']}', textAlign: g['layout'] == 'FESTIVE' ? TextAlign.center : TextAlign.start, style: const TextStyle(color: Colors.white))),
    ]);
    final body = switch (g['layout']) {
      'IMAGE' => pic!,
      'CLASSIC' => Column(children: [if (pic != null) SizedBox(height: 140, child: pic), Padding(padding: const EdgeInsets.fromLTRB(16, 16, 40, 16), child: SizedBox(width: double.infinity, child: text))]),
      'MINIMAL' => Padding(padding: const EdgeInsets.fromLTRB(16, 12, 40, 12), child: SizedBox(width: double.infinity, child: text)),
      _ => Stack(children: [if (pic != null) Positioned.fill(child: Opacity(opacity: .35, child: pic)), Padding(padding: const EdgeInsets.fromLTRB(24, 28, 24, 28), child: SizedBox(width: double.infinity, child: text))]),
    };
    return Padding(padding: const EdgeInsets.only(bottom: 12), child: Semantics(container: true, label: 'Greeting', child: ClipRRect(borderRadius: BorderRadius.circular(16), child: Container(
      key: Key('greeting-${g['id']}-${g['version']}'),
      decoration: BoxDecoration(gradient: LinearGradient(colors: colors)),
      child: Stack(children: [body, if (g['dismissible'] == true) Positioned(right: 4, top: 4, child: IconButton(key: const Key('greeting-close'), tooltip: 'Close greeting', color: Colors.white,
          icon: const Icon(Icons.close), onPressed: () async { await cache.dismiss(g); await _pick(); setState(() => _g = null); }))]),
    ))));
  }
}

/// In-app pop-up for a new alert while the app is open (mirrors the staff web toast).
class _AlertToast extends StatelessWidget {
  const _AlertToast({super.key, required this.title, required this.body, required this.onOpen, required this.onClose});
  final String title, body;
  final VoidCallback onOpen, onClose;
  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    return Padding(
      padding: const EdgeInsets.only(bottom: 8),
      child: Material(
        key: const Key('alert-toast'),
        elevation: 8, color: scheme.surface, borderRadius: BorderRadius.circular(14),
        child: Padding(
          padding: const EdgeInsets.fromLTRB(14, 12, 8, 10),
          child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
            CircleAvatar(radius: 16, backgroundColor: scheme.primaryContainer, child: Icon(Icons.chat_bubble, size: 16, color: scheme.onPrimaryContainer)),
            const SizedBox(width: 10),
            Expanded(child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
              Text(title, style: const TextStyle(fontWeight: FontWeight.w600, fontSize: 14)),
              if (body.isNotEmpty) Padding(padding: const EdgeInsets.only(top: 2), child: Text(body, maxLines: 2, overflow: TextOverflow.ellipsis, style: TextStyle(fontSize: 12, color: scheme.onSurfaceVariant))),
              const SizedBox(height: 6),
              Row(children: [
                TextButton(key: const Key('alert-toast-open'), onPressed: onOpen, style: TextButton.styleFrom(visualDensity: VisualDensity.compact, padding: const EdgeInsets.only(right: 12)), child: const Text('Open')),
                TextButton(key: const Key('alert-toast-close'), onPressed: onClose, style: TextButton.styleFrom(visualDensity: VisualDensity.compact), child: const Text('Close')),
              ]),
            ])),
          ]),
        ),
      ),
    );
  }
}

/// Trackzy branding for the Shipping tab, with the China Drop & Ship entry.
class TrackzyShippingHeader extends StatelessWidget {
  const TrackzyShippingHeader({super.key});
  @override
  Widget build(BuildContext context) {
    return Card(
      key: const Key('trackzy-header'),
      margin: const EdgeInsets.only(bottom: 8),
      child: Padding(
        padding: const EdgeInsets.all(12),
        child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          const Row(children: [
            TrackzyLogo(key: Key('trackzy-logo'), height: 44),
            SizedBox(width: 10),
            Expanded(child: Text('Shipping & China Drop & Ship', style: TextStyle(fontWeight: FontWeight.w700))),
          ]),
          const SizedBox(height: 4),
          const Text('Standard freight from China to India, or buy on Taobao, 1688, Alibaba or AliExpress and drop it at our China warehouse.'),
          const SizedBox(height: 8),
          FilledButton.icon(
            key: const Key('new-drop-ship'),
            icon: const Icon(Icons.warehouse_outlined),
            label: const Text('China Drop & Ship'),
            onPressed: () async {
              final home = context.findAncestorStateOfType<_HomeScreenState>();
              if (home == null) return;
              await home._open(NewDropShipScreen(api: home.api));
              await home._refresh();
            },
          ),
        ]),
      ),
    );
  }
}
