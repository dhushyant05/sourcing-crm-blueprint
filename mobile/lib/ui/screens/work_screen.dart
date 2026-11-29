import 'package:flutter/material.dart';

import '../../l10n/l10n.dart';
import 'orders_screen.dart';
import 'quotes_screen.dart';

/// Quotes and orders under one Work tab, so the bottom bar stays at five destinations.
class WorkScreen extends StatelessWidget {
  const WorkScreen({super.key, required this.showQuotes});
  final bool showQuotes;

  @override
  Widget build(BuildContext context) {
    final l = context.l10n;
    if (!showQuotes) return const OrdersScreen();
    return DefaultTabController(
      length: 2,
      child: Scaffold(
        appBar: AppBar(
          title: Text(l.workTab),
          bottom: TabBar(tabs: [
            Tab(key: const Key('nav-quotes'), text: l.quotesTab),
            Tab(key: const Key('nav-orders'), text: l.ordersTab),
          ]),
        ),
        body: const TabBarView(children: [
          QuotesScreen(embedded: true),
          OrdersScreen(embedded: true),
        ]),
      ),
    );
  }
}
