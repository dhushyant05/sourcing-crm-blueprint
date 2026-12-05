import 'dart:async';
import '../services/push.dart';
import '../services/chat_outbox.dart';
import 'package:connectivity_plus/connectivity_plus.dart';
import 'screens/customers_screen.dart';
import 'screens/registrations_screen.dart';
import 'package:flutter/material.dart';
import 'widgets/version_label.dart';

import '../l10n/l10n.dart';
import 'package:provider/provider.dart';

import '../core/roles.dart';
import '../data/models/models.dart';
import '../services/notifications.dart';
import '../services/session.dart';
import 'screens/dashboard_screen.dart';
import 'screens/notifications_screen.dart';
import 'screens/leads_screen.dart';
import 'screens/settings_screen.dart';
import 'screens/shipping_screen.dart';
import 'screens/admin_screen.dart';
import 'screens/products_screen.dart';
import 'screens/work_screen.dart';
import 'screens/inbox_screen.dart';
import 'screens/mail_screen.dart';
import 'widgets/floating_chat_button.dart';

class HomeShell extends StatefulWidget {
  const HomeShell({super.key});
  @override
  State<HomeShell> createState() => _HomeShellState();
}

class _HomeShellState extends State<HomeShell> with WidgetsBindingObserver {
  int _i = 0;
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
    // Email alerts carry the mailbox + thread in the stored notification's detail.
    if (t['kind'] == 'MAIL') {
      final n = _nc.items.where((x) => x.id == t['notificationId']).firstOrNull;
      Navigator.of(context).push(MaterialPageRoute(builder: (_) => n != null ? notifTarget(n) : const MailScreen()));
      return;
    }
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
        body: Stack(children: [
          IndexedStack(index: idx, children: pages),
          if (s.perms.canChat) const Positioned.fill(child: FloatingChatButton()),
        ]),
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
    // Five-tab bar: Home, Leads, Work (quotes + orders), Inbox (chats + notifications), More.
    final showQ = s.perms.canViewQuotes;
    final pages = <Widget>[const DashboardScreen(), const LeadsScreen(), WorkScreen(showQuotes: showQ), const InboxScreen(), const MoreScreen()];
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
        Expanded(child: Stack(children: [
          IndexedStack(index: idx, children: pages),
          // Floating, draggable chat bubble (snaps to an edge, stays above the bottom bar and screen buttons).
          if (s.perms.canChat) const Positioned.fill(child: FloatingChatButton()),
        ])),
      ]),
      bottomNavigationBar: Column(mainAxisSize: MainAxisSize.min, children: [NavigationBar(
        labelBehavior: NavigationDestinationLabelBehavior.alwaysShow,
        selectedIndex: idx,
        onDestinationSelected: (i) => setState(() => _i = i),
        destinations: [
          NavigationDestination(icon: const Icon(Icons.home_outlined), selectedIcon: const Icon(Icons.home), label: context.l10n.homeTab),
          NavigationDestination(icon: const Icon(Icons.people_outline), selectedIcon: const Icon(Icons.people), label: context.l10n.leads),
          NavigationDestination(key: const Key('nav-work'), icon: const Icon(Icons.work_outline), selectedIcon: const Icon(Icons.work), label: context.l10n.workTab),
          NavigationDestination(key: const Key('nav-inbox'),
              icon: Badge(isLabelVisible: nc.unread > 0, label: Text('${nc.unread}'), child: const Icon(Icons.inbox_outlined)),
              selectedIcon: Badge(isLabelVisible: nc.unread > 0, label: Text('${nc.unread}'), child: const Icon(Icons.inbox)),
              label: context.l10n.inboxTab),
          NavigationDestination(icon: const Icon(Icons.more_horiz), label: context.l10n.more),
        ],
      ), Container(width: double.infinity, color: Theme.of(context).colorScheme.surfaceContainer, child: const SafeArea(top: false, child: VersionLabel()))]),
    ); }));
  }
}

/// Shipping, Products, Customers, Admin and Settings live here. Chats are on the Inbox tab.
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
      if (context.read<Session>().perms.canSeeRegistrations) tile(Icons.how_to_reg_outlined, 'Customer registrations', const RegistrationsScreen()),
      const MailTile(),
      tile(Icons.local_shipping_outlined, l.shipping, const ShippingScreen()),
      const AdminSection(),
      tile(Icons.settings_outlined, l.settings, const SettingsScreen()),
    ]));
  }
}
