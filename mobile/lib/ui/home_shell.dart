import 'dart:async';
import '../services/push.dart';
import '../services/chat_outbox.dart';
import 'package:connectivity_plus/connectivity_plus.dart';
import 'screens/customers_screen.dart';
import 'package:flutter/material.dart';
import 'widgets/version_label.dart';

import '../l10n/l10n.dart';
import 'package:provider/provider.dart';

import '../core/roles.dart';
import '../data/models/models.dart';
import '../services/notifications.dart';
import '../services/session.dart';
import 'screens/notifications_screen.dart';
import 'screens/chat_list_screen.dart';
import 'screens/dashboard_screen.dart';
import 'screens/leads_screen.dart';
import 'screens/settings_screen.dart';
import 'screens/shipping_screen.dart';
import 'screens/quotes_screen.dart';
import 'screens/orders_screen.dart';
import 'screens/admin_screen.dart';
import 'screens/products_screen.dart';
import 'widgets/floating_chat_button.dart';

class HomeShell extends StatefulWidget {
  const HomeShell({super.key});
  @override
  State<HomeShell> createState() => _HomeShellState();
}

class _HomeShellState extends State<HomeShell> with WidgetsBindingObserver {
  int _i = 0;
  static const _pages = [DashboardScreen(), LeadsScreen(), QuotesScreen(), OrdersScreen(), NotificationsScreen(), MoreScreen()];
  late final NotificationCenter _nc;

  @override
  void initState() {
    super.initState();
    final ses = context.read<Session>();
    _nc = NotificationCenter(ses.repo)..onChange = ses.onServerChange;
    WidgetsBinding.instance.addObserver(this);
    _nc.onOpen = _openTarget;
    // Replies (screen, notification quick reply) go through one offline queue: sending / sent / failed, retried on reconnect.
    ChatOutbox.instance ??= ChatOutbox(() => context.read<Session>().repo);
    ChatOutbox.instance!.repo = () => context.read<Session>().repo;
    unawaited(ChatOutbox.instance!.start());
    try { _net = Connectivity().onConnectivityChanged.listen((r) { if (!r.contains(ConnectivityResult.none)) unawaited(ChatOutbox.instance?.kick()); }, onError: (_) {}); } catch (_) {}
    _nc.onQuickReply = (cid, text) async {
      final it = await ChatOutbox.instance!.send(cid, text);
      return it.state != OutboxState.failed || !it.rejected; // queued offline counts as done
    };
    // Marketplace Team is catalog-only but still works the Customer support desk, so it needs chat alerts too.
    if (!ses.perms.catalogOnly || ses.perms.canSupportDesk) {
      _nc.start();
      _nc.requestPermission();
      WidgetsBinding.instance.addPostFrameCallback((_) { if (mounted) { unawaited(_nc.openLaunchTarget()); unawaited(_initPush()); } });
    }
  }

  StreamSubscription? _net;

  /// Firebase push when the super admin has configured it; otherwise the keep-alive service is the fallback.
  Future<void> _initPush() async {
    final ses = context.read<Session>();
    final t = await Push.init(ses.registerDevice, config: () => ses.repo.pushConfig());
    _nc.fcmActive = t != null;
    if (!mounted) return;
    if (_nc.fcmActive) {
      if (_nc.keepAlive) unawaited(_nc.stopKeepAlive());
    } else {
      _keepAlive();
    }
  }

  /// Support-desk staff without Firebase push: keep a foreground "listening" service so website chat alerts still arrive
  /// in the background.
  void _keepAlive() {
    final ses = context.read<Session>();
    if (!ses.perms.canSupportDesk || _nc.fcmActive) return;
    unawaited(_nc.startKeepAlive(title: 'Source Easy', body: context.l10n.chatAlertsListening));
  }

  void _openTarget(Map<String, String?> t) {
    if (!mounted) return;
    final n = AppNotification(id: t['notificationId'] ?? '', kind: t['kind'] ?? (t['conversationId'] != null ? 'CHAT_MESSAGE' : 'ASSIGNED'),
        leadId: t['leadId'], conversationId: t['conversationId']);
    if (!n.isChat && n.leadId == null) return;
    Navigator.of(context).push(MaterialPageRoute(builder: (_) => notifTarget(n)));
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState st) {
    // Keep the live stream while backgrounded so a system notification (with the bell) still fires. When the activity
    // is closed it stops, unless the keep-alive service holds the process (the engine is cached and keeps running).
    if (st == AppLifecycleState.resumed) {
      _nc.start();
      unawaited(ChatOutbox.instance?.kick());
      if (_nc.fcmActive) { _keepAlive(); } else { unawaited(_initPush()); }
    } else if (st == AppLifecycleState.detached && !_nc.keepAlive) {
      _nc.stop();
    }
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    unawaited(_nc.stopKeepAlive()); // signed out
    _net?.cancel();
    ChatOutbox.instance?.stop();
    _nc.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final s = context.watch<Session>();
    final catalogOnly = s.perms.catalogOnly;
    // Privacy: China users' system notifications show only the SE reference + product.
    final china = s.role.office == Office.china;
    _nc.describe = china ? (n) => [n.leadRef ?? '', n.product ?? ''].where((x) => x.isNotEmpty).join(' · ') : (n) => notifText(context, n);
    _nc.title = context.l10n.newLeadNotif;
    _nc.chatTitle = context.l10n.newChatNotif;
    if (catalogOnly) {
      final pages = <Widget>[const ProductsScreen(), const SettingsScreen()];
      final idx = _i.clamp(0, pages.length - 1);
      return Scaffold(
        body: IndexedStack(index: idx, children: pages),
        floatingActionButton: s.perms.canChat ? const FloatingChatButton() : null,
        bottomNavigationBar: Column(mainAxisSize: MainAxisSize.min, children: [NavigationBar(
          selectedIndex: idx,
          onDestinationSelected: (i) => setState(() => _i = i),
          destinations: const [
            NavigationDestination(icon: Icon(Icons.storefront_outlined), selectedIcon: Icon(Icons.storefront), label: 'Products'),
            NavigationDestination(icon: Icon(Icons.settings_outlined), selectedIcon: Icon(Icons.settings), label: 'Settings'),
          ],
        ), Container(width: double.infinity, color: Theme.of(context).colorScheme.surfaceContainer, child: const SafeArea(top: false, child: VersionLabel()))]),
      );
    }
    // Per-user permissions: hide the Quotes tab when /api/me does not grant quotes.view (updates live).
    final showQ = s.perms.canViewQuotes;
    final pages = showQ ? _pages : [..._pages.take(2), ..._pages.skip(3)];
    final idx = _i.clamp(0, pages.length - 1);
    return ChangeNotifierProvider.value(value: _nc, child: Builder(builder: (context) { final nc = context.watch<NotificationCenter>(); return Scaffold(
      body: Column(children: [
        if (!s.online || s.pendingOps > 0)
          MaterialBanner(
            content: Text(!s.online
                ? context.l10n.offlineQueued('${s.pendingOps}')
                : context.l10n.waitingToSync('${s.pendingOps}')),
            leading: Icon(s.online ? Icons.sync : Icons.cloud_off),
            actions: [TextButton(onPressed: s.syncNow, child: Text(context.l10n.syncNow))],
          ),
        Expanded(child: IndexedStack(index: idx, children: pages)),
      ]),
      floatingActionButton: s.perms.canChat ? const FloatingChatButton() : null,
      bottomNavigationBar: Column(mainAxisSize: MainAxisSize.min, children: [NavigationBar(
        labelBehavior: NavigationDestinationLabelBehavior.alwaysShow,
        selectedIndex: idx,
        onDestinationSelected: (i) => setState(() => _i = i),
        destinations: [
          NavigationDestination(icon: const Icon(Icons.dashboard_outlined), selectedIcon: const Icon(Icons.dashboard), label: context.l10n.dashboard),
          NavigationDestination(icon: const Icon(Icons.people_outline), selectedIcon: const Icon(Icons.people), label: context.l10n.leads),
          if (showQ) NavigationDestination(key: const Key('nav-quotes'), icon: const Icon(Icons.request_quote_outlined), selectedIcon: const Icon(Icons.request_quote), label: context.l10n.quotesTab),
          NavigationDestination(key: const Key('nav-orders'), icon: const Icon(Icons.inventory_2_outlined), selectedIcon: const Icon(Icons.inventory_2), label: context.l10n.ordersTab),
          NavigationDestination(key: const Key('nav-notifications'),
              icon: Badge(isLabelVisible: nc.unread > 0, label: Text('${nc.unread}'), child: const Icon(Icons.notifications_outlined)),
              selectedIcon: Badge(isLabelVisible: nc.unread > 0, label: Text('${nc.unread}'), child: const Icon(Icons.notifications)),
              label: context.l10n.notifications),
          NavigationDestination(icon: const Icon(Icons.more_horiz), label: context.l10n.more),
        ],
      ), Container(width: double.infinity, color: Theme.of(context).colorScheme.surfaceContainer, child: const SafeArea(top: false, child: VersionLabel()))]),
    ); }));
  }
}

/// Shipping, Chat and Settings moved here to make room for Quotes and Orders.
class MoreScreen extends StatelessWidget {
  const MoreScreen({super.key});
  @override
  Widget build(BuildContext context) {
    final l = context.l10n;
    Widget tile(IconData i, String t, Widget page) => ListTile(leading: Icon(i), title: Text(t), trailing: const Icon(Icons.chevron_right),
        onTap: () => Navigator.push(context, MaterialPageRoute(builder: (_) => page)));
    return Scaffold(appBar: AppBar(title: Text(l.more)), body: ListView(children: [
      if (context.read<Session>().perms.canEditCatalog) tile(Icons.storefront_outlined, 'Products', const ProductsScreen()),
      if (context.read<Session>().perms.canSeeCustomers) tile(Icons.contacts_outlined, l.customers, const CustomersScreen()),
      tile(Icons.local_shipping_outlined, l.shipping, const ShippingScreen()),
      tile(Icons.chat_bubble_outline, l.chat, const ChatListScreen()),
      const AdminSection(),
      tile(Icons.settings_outlined, l.settings, const SettingsScreen()),
    ]));
  }
}
