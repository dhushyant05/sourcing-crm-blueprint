import 'dart:async';

import 'package:flutter/material.dart';
import 'package:intl/intl.dart';
import 'package:provider/provider.dart';

import '../../l10n/l10n.dart';
import '../../services/session.dart';
import '../widgets/delete_lead.dart' show tDel;
import 'chat_screen.dart';
import 'internal_chat_screen.dart';

/// Opens any chat by conversation id (notification taps, inbox rows): website/portal/partner-site support chats and
/// supplier email open [SupportChatScreen], channels and DMs open [InternalChatScreen], lead threads open [ChatScreen].
/// Access is decided by the server; a 403/404 shows a short message instead of the thread.
class ConversationScreen extends StatefulWidget {
  const ConversationScreen({super.key, required this.conversationId});
  final String conversationId;
  @override
  State<ConversationScreen> createState() => _ConversationScreenState();
}

class _ConversationScreenState extends State<ConversationScreen> {
  late final Future<Map<String, dynamic>> _f = context.read<Session>().repo.conversation(widget.conversationId);

  @override
  Widget build(BuildContext context) {
    return FutureBuilder<Map<String, dynamic>>(
      future: _f,
      builder: (c, snap) {
        if (snap.hasError) {
          return Scaffold(
            appBar: AppBar(title: Text(c.l10n.chat)),
            body: Center(child: Padding(padding: const EdgeInsets.all(24),
                child: Text(tDel(c, 'This conversation is not available to you.', '你无法查看此对话。'), textAlign: TextAlign.center))),
          );
        }
        if (!snap.hasData) return Scaffold(appBar: AppBar(title: Text(c.l10n.chat)), body: const Center(child: CircularProgressIndicator()));
        final d = snap.data!;
        final kind = d['kind'] as String?;
        if (kind == 'CUSTOMER_SUPPORT' || kind == 'SUPPLIER_EMAIL') return SupportChatScreen(conversationId: widget.conversationId, initial: d);
        if (kind == 'CHANNEL' || kind == 'DM') return InternalChatScreen(conversationId: widget.conversationId, title: d['title'] as String?);
        final leadId = d['leadId'] as String?;
        if (leadId != null) return ChatScreen(leadId: leadId, leadRef: d['leadRef'] as String?, title: d['product'] as String?);
        return Scaffold(appBar: AppBar(title: Text(c.l10n.chat)), body: const SizedBox.shrink());
      },
    );
  }
}

String siteLabel(String? site) => site == 'fortune_engineering' ? 'Fortune Engineering' : 'Source Easy';

/// Customer support (website, portal, Fortune Engineering embed) or supplier email thread, answerable from the app.
/// Replies go to the customer's chat window (or by email for email threads); "Internal note" replies stay staff-only.
class SupportChatScreen extends StatefulWidget {
  const SupportChatScreen({super.key, required this.conversationId, this.initial, this.pollEvery = const Duration(seconds: 5)});
  final String conversationId;
  final Map<String, dynamic>? initial;
  final Duration pollEvery;
  @override
  State<SupportChatScreen> createState() => _SupportChatScreenState();
}

class _SupportChatScreenState extends State<SupportChatScreen> {
  final _input = TextEditingController();
  Map<String, dynamic>? _d;
  String? _error;
  bool _sending = false, _internal = false;
  Timer? _poll;
  DateTime _lastTyping = DateTime.fromMillisecondsSinceEpoch(0);
  String? _lastReadId;

  @override
  void initState() {
    super.initState();
    _d = widget.initial;
    _markRead();
    if (_d == null) _refresh();
    _poll = Timer.periodic(widget.pollEvery, (_) => _refresh());
  }

  List<Map<String, dynamic>> get _msgs =>
      ((_d?['messages'] as List?) ?? const []).whereType<Map>().map((e) => Map<String, dynamic>.from(e)).toList();

  Future<void> _refresh() async {
    try {
      final d = await context.read<Session>().repo.conversation(widget.conversationId);
      if (!mounted) return;
      setState(() { _d = d; _error = null; });
      _markRead();
    } catch (e) {
      if (mounted) setState(() => _error = '$e');
    }
  }

  void _markRead() {
    final last = _msgs.isEmpty ? null : '${_msgs.last['id']}';
    if (last == null || last == _lastReadId) return;
    _lastReadId = last;
    unawaited(context.read<Session>().repo.markConversationRead(widget.conversationId).catchError((_) {}));
  }

  void _typing() {
    if (_internal) return;
    final now = DateTime.now();
    if (now.difference(_lastTyping) < const Duration(seconds: 3)) return;
    _lastTyping = now;
    unawaited(context.read<Session>().repo.typingPing(widget.conversationId).catchError((_) {}));
  }

  Future<void> _send() async {
    final text = _input.text.trim();
    if (text.isEmpty || _sending) return;
    setState(() => _sending = true);
    try {
      await context.read<Session>().repo.sendSupportReply(widget.conversationId, text, internal: _internal);
      _input.clear();
      await _refresh();
    } catch (e) {
      if (mounted) ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(context.l10n.notSent('$e'))));
    } finally {
      if (mounted) setState(() => _sending = false);
    }
  }

  @override
  void dispose() {
    _poll?.cancel();
    _input.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final cs = Theme.of(context).colorScheme;
    final l = context.l10n;
    final d = _d;
    final email = d?['kind'] == 'SUPPLIER_EMAIL' || d?['channel'] == 'EMAIL';
    final title = (d?['guestName'] as String?) ?? (d?['leadRef'] as String?) ?? tDel(context, 'Customer chat', '客户聊天');
    final sub = [
      if (d?['kind'] == 'CUSTOMER_SUPPORT') siteLabel(d?['sourceSite'] as String?),
      if ((d?['product'] as String?)?.isNotEmpty ?? false) d!['product'] as String,
      if ((d?['guestEmail'] as String?)?.isNotEmpty ?? false) d!['guestEmail'] as String,
      if ((d?['guestPhone'] as String?)?.isNotEmpty ?? false) d!['guestPhone'] as String,
    ].join(' · ');
    final msgs = _msgs;
    return Scaffold(
      key: const Key('support-chat-screen'),
      appBar: AppBar(
        title: Text(title),
        bottom: sub.isEmpty ? null : PreferredSize(
          preferredSize: const Size.fromHeight(20),
          child: Padding(padding: const EdgeInsets.only(bottom: 6, left: 16, right: 16),
              child: Text(sub, maxLines: 1, overflow: TextOverflow.ellipsis, style: Theme.of(context).textTheme.bodySmall)),
        ),
      ),
      body: Column(children: [
        if (_error != null) MaterialBanner(content: Text(_error!), actions: [TextButton(onPressed: _refresh, child: Text(l.retry))]),
        if ((d?['assignedToName'] as String?) != null)
          Padding(padding: const EdgeInsets.fromLTRB(12, 6, 12, 0),
              child: Text(tDel(context, 'Assigned to ${d!['assignedToName']}', '已分配给 ${d['assignedToName']}'), style: Theme.of(context).textTheme.labelSmall)),
        Expanded(
          child: d == null
              ? const Center(child: CircularProgressIndicator())
              : ListView.builder(
                  key: const Key('support-messages'),
                  reverse: true,
                  padding: const EdgeInsets.all(12),
                  itemCount: msgs.length,
                  itemBuilder: (c, i) {
                    final m = msgs[msgs.length - 1 - i];
                    final author = (m['authorKind'] as String?) ?? 'staff';
                    final note = m['visibility'] == 'staff_only';
                    final at = DateTime.tryParse('${m['at'] ?? ''}')?.toLocal();
                    final files = (m['attachments'] as List?)?.length ?? 0;
                    if (author == 'system') {
                      return Padding(padding: const EdgeInsets.symmetric(vertical: 6),
                          child: Center(child: Text('${m['content'] ?? ''}', style: Theme.of(c).textTheme.labelSmall)));
                    }
                    final staff = author == 'staff';
                    return Align(
                      alignment: staff ? Alignment.centerRight : Alignment.centerLeft,
                      child: Container(
                        margin: const EdgeInsets.symmetric(vertical: 4),
                        padding: const EdgeInsets.all(10),
                        constraints: BoxConstraints(maxWidth: MediaQuery.of(c).size.width * .78),
                        decoration: BoxDecoration(
                          color: note ? Colors.amber.shade100 : staff ? cs.primaryContainer : cs.surfaceContainerHighest,
                          borderRadius: BorderRadius.circular(12),
                        ),
                        child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                          Text(note ? '${m['senderName'] ?? ''} · ${tDel(c, 'Internal note', '内部备注')}' : '${m['senderName'] ?? ''}',
                              style: TextStyle(fontWeight: FontWeight.bold, color: cs.primary, fontSize: 12)),
                          if ('${m['content'] ?? ''}'.isNotEmpty) Text('${m['content']}'),
                          if (files > 0) Text(tDel(c, '$files attachment(s) — open on web', '$files 个附件（请在网页版查看）'), style: Theme.of(c).textTheme.labelSmall),
                          if (at != null) Text(DateFormat('dd MMM HH:mm').format(at), style: Theme.of(c).textTheme.labelSmall),
                        ]),
                      ),
                    );
                  },
                ),
        ),
        SafeArea(
          child: Padding(
            padding: const EdgeInsets.fromLTRB(8, 0, 8, 8),
            child: Column(mainAxisSize: MainAxisSize.min, children: [
              Row(children: [
                FilterChip(
                  key: const Key('support-internal-toggle'),
                  label: Text(tDel(context, 'Internal note', '内部备注')),
                  selected: _internal,
                  onSelected: (v) => setState(() => _internal = v),
                ),
                const SizedBox(width: 8),
                Expanded(child: Text(
                  _internal ? tDel(context, 'Only staff will see this.', '仅员工可见。')
                      : email ? tDel(context, 'Reply is sent by email.', '回复将通过邮件发送。') : tDel(context, 'The customer sees this reply.', '客户会看到此回复。'),
                  style: Theme.of(context).textTheme.labelSmall)),
              ]),
              Row(children: [
                Expanded(child: TextField(
                  key: const Key('support-input'),
                  controller: _input, minLines: 1, maxLines: 4,
                  decoration: InputDecoration(hintText: l.message, isDense: true),
                  onChanged: (_) => _typing(),
                  onSubmitted: (_) => _send(),
                )),
                const SizedBox(width: 8),
                IconButton.filled(key: const Key('support-send'), onPressed: _sending ? null : _send, icon: const Icon(Icons.send)),
              ]),
            ]),
          ),
        ),
      ]),
    );
  }
}
