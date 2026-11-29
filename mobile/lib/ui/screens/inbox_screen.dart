import 'package:flutter/material.dart';
import 'package:provider/provider.dart';

import '../../l10n/l10n.dart';
import '../../services/notifications.dart';
import '../../services/session.dart';
import '../widgets/language_switch.dart';
import '../widgets/presence_toggle.dart';
import 'chat_list_screen.dart';
import 'notifications_screen.dart';

/// Chats and system notifications under one Inbox tab.
class InboxScreen extends StatelessWidget {
  const InboxScreen({super.key});

  @override
  Widget build(BuildContext context) {
    final l = context.l10n;
    final unread = context.watch<NotificationCenter>().unread;
    final presence = context.watch<Session>().presence;
    return DefaultTabController(
      length: 2,
      child: Scaffold(
        appBar: AppBar(
          title: Text(l.inboxTab),
          actions: [
            if (presence != null) PresenceToggle(presence: presence),
            const LanguageSwitch(),
          ],
          bottom: TabBar(tabs: [
            Tab(key: const Key('nav-chats'), text: l.chat),
            Tab(
              key: const Key('nav-notifications'),
              child: Badge(isLabelVisible: unread > 0, label: Text('$unread'), child: Text(l.notifications)),
            ),
          ]),
        ),
        body: const TabBarView(children: [
          ChatListScreen(embedded: true),
          NotificationsScreen(embedded: true),
        ]),
      ),
    );
  }
}
