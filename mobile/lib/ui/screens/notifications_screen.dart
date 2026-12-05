import 'package:flutter/material.dart';
import 'mail_screen.dart';
import 'conversation_screen.dart';
import 'package:provider/provider.dart';

import '../../l10n/codes.dart';
import '../../l10n/l10n.dart';
import '../../data/models/models.dart';
import '../../services/notifications.dart';
import '../widgets/common.dart';
import '../widgets/delete_lead.dart' show tDel;
import '../../l10n/web_strings.dart';
import 'lead_detail_screen.dart';
import 'registrations_screen.dart';
import 'shipping_requests_screen.dart';

/// Privacy: text uses only the SE reference, product summary and the staff name of who handed it over.
String notifText(BuildContext context, AppNotification n) {
  final l = context.l10n;
  final ref = n.leadRef ?? '—', product = n.product ?? l.lead;
  final by = n.byName == null ? '' : l.notifBy(n.byName!);
  switch (n.kind) {
    case 'SENT_BACK' || 'INFO_PROVIDED' || 'QUOTE_REVISED':
      final b = n.byName == null ? tw(context, 'notif.${n.kind}_nobody', {'ref': ref}) : tw(context, 'notif.${n.kind}', {'by': n.byName, 'ref': ref});
      return '$ref · $product: $b${(n.detail ?? '').isNotEmpty ? ' — “${n.detail}”' : ''}';
    case 'RETURNED': return l.notifReturned(ref, product, by);
    case 'QUOTE_ACCEPTED': return l.notifQuoteAccepted(ref, product, by);
    case 'QUOTE_REVERTED': return n.byName == null ? '$ref · $product: ${tw(context, 'notif.QUOTE_REVERTED_nobody', {'ref': ref})}' : '$ref · $product: ${tw(context, 'notif.QUOTE_REVERTED', {'by': n.byName, 'ref': ref})}';
    case 'QUOTE_REJECTED': return l.notifQuoteRejected(ref, product, by);
    case 'ORDER_NEW': return l.notifOrderNew(ref, product, by);
    case 'ORDER_UPDATE': return l.notifOrderUpdate(ref, product, by);
    case 'QUEUE': return l.notifQueue(ref, product, codeLabel(context, n.office ?? 'INDIA'), by);
    case 'SLA_WARN': return tDel(context, '$ref · $product: SLA about to expire — act now', '$ref · $product：时限即将到期，请立即处理');
    case 'LEAD_COMPLETED': return tDel(context, '$ref · $product: delivered — closed as Completed', '$ref · $product：已交付，已完成关闭');
    case 'SLA_BREACH': return tDel(context, '$ref · $product: SLA breached', '$ref · $product：已超时');
    case 'MAIL':
      return '${tDel(context, 'New email', '新邮件')} · ${n.product ?? n.byName ?? ''}';
    case 'CHAT_MESSAGE':
      final who = (n.byName ?? '').isNotEmpty ? '${n.byName}: ' : '';
      final body = (n.detail ?? '').isNotEmpty ? n.detail! : tDel(context, 'New chat message', '新聊天消息');
      return '$ref · $who$body';
    case 'SHIP_READY' || 'SHIP_REQUEST' || 'SHIP_REQUEST_UPDATE' || 'SHIP_SLA_WARN' || 'SHIP_SLA_BREACH':
      return '${tw(context, 'notif.${n.kind}', {'ref': ref})}${n.product != null ? ' · ${n.product}' : ''}${(n.detail ?? '').isNotEmpty ? ' — ${n.detail}' : ''}';
    case 'PREMIUM_PAID':
      return tDel(context, '$ref · $product: Source a product payment received${(n.detail ?? '').isNotEmpty ? ' — ${n.detail}' : ''}', '$ref · $product：已收到付款${(n.detail ?? '').isNotEmpty ? ' — ${n.detail}' : ''}');
    case 'CUSTOMER_REGISTRATION':
      return tDel(context, 'New customer registration: ${n.product ?? ''} — verify by phone', '新客户注册：${n.product ?? ''}');
    case 'PREMIUM_NEW':
      return tDel(context, '$ref · $product: new Source a product request', '$ref · $product：新的代采购申请');
    default: return l.notifAssigned(ref, product, by);
  }
}

class NotificationsScreen extends StatelessWidget {
  const NotificationsScreen({super.key, this.embedded = false});
  final bool embedded;
  @override
  Widget build(BuildContext context) {
    final nc = context.watch<NotificationCenter>();
    return Scaffold(
      appBar: embedded ? null : AppBar(title: Text(context.l10n.notifications), actions: [
        if (nc.unread > 0) TextButton(key: const Key('mark-all'), onPressed: () => nc.markRead(), child: Text(context.l10n.markAllRead)),
      ]),
      body: Column(children: [
        if (embedded && nc.unread > 0) Align(alignment: Alignment.centerRight, child: TextButton(key: const Key('mark-all'), onPressed: () => nc.markRead(), child: Text(context.l10n.markAllRead))),
        Expanded(child: RefreshIndicator(
        onRefresh: nc.poll,
        child: nc.items.isEmpty
            ? ListView(children: [Padding(padding: const EdgeInsets.all(32), child: Center(child: Text(context.l10n.noNotifications)))])
            : ListView.separated(
                itemCount: nc.items.length,
                separatorBuilder: (_, _) => const Divider(height: 1),
                itemBuilder: (c, i) {
                  final n = nc.items[i];
                  return ListTile(
                    key: Key('notif-${n.id}'),
                    leading: Icon(n.kind == 'SENT_BACK' || n.kind == 'REVISE_REQUESTED' ? Icons.reply : n.kind == 'RETURNED' ? Icons.reply : n.kind == 'QUEUE' ? Icons.inbox_outlined : n.kind.startsWith('SLA') ? Icons.timer_outlined : n.kind == 'LEAD_COMPLETED' ? Icons.task_alt : n.kind == 'MAIL' ? Icons.mail_outline : Icons.assignment_ind_outlined,
                        color: n.read ? Colors.grey : Theme.of(c).colorScheme.primary),
                    title: Text(notifText(c, n), style: TextStyle(fontWeight: n.read ? FontWeight.normal : FontWeight.w600)),
                    subtitle: n.createdAt == null ? null : Text(dateFmt.format(n.createdAt!.toLocal())),
                    trailing: n.read ? null : const Badge(smallSize: 8),
                    onTap: () {
                      if (!n.read) nc.markRead(n.id);
                      Navigator.push(c, MaterialPageRoute(builder: (_) => notifTarget(n)));
                    },
                  );
                },
              ),
      )),
      ]),
    );
  }
}

/// Deep link for a notification: shipping-request kinds open their screen (the id is a shipping request, not a lead).
/// Chat notifications open the conversation itself (support chats, channels and DMs have no lead).
Widget notifTarget(AppNotification n) => switch (n.kind) {
      'MAIL' => mailTarget(n.detail),
      _ when n.isChat => ConversationScreen(conversationId: n.conversationId!),
      'CUSTOMER_REGISTRATION' => const RegistrationsScreen(),
      'SHIP_READY' => ChinaShippingRequestsScreen(openId: n.leadId),
      'SHIP_REQUEST' || 'SHIP_REQUEST_UPDATE' || 'SHIP_SLA_WARN' || 'SHIP_SLA_BREACH' => IndiaShippingRequestsScreen(openId: n.leadId),
      _ when n.leadId != null => LeadDetailScreen(leadId: n.leadId!),
      _ => const SizedBox.shrink(),
    };
