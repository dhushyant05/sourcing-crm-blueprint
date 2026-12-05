import 'package:flutter/material.dart';

import '../../l10n/l10n.dart';
import 'package:provider/provider.dart';

import '../../services/customer_seen.dart';
import '../../services/session.dart';
import '../widgets/language_switch.dart';
import '../widgets/common.dart';
import '../widgets/delete_lead.dart' show tDel;
import '../widgets/presence_toggle.dart';
import 'chat_screen.dart';
import 'conversation_screen.dart';
import 'internal_chat_screen.dart';

/// Channels, direct messages, then personal and team inboxes.
class ChatListScreen extends StatefulWidget {
  const ChatListScreen({super.key, this.embedded = false});
  final bool embedded;
  @override
  State<ChatListScreen> createState() => _ChatListScreenState();
}

class _ChatListScreenState extends State<ChatListScreen> {
  late Future<_InboxData> _f;
  String? _inboxId;
  /// Customer support inbox filter: all, waiting (customer awaiting a reply, oldest first) or mine (claimed by me).
  String _supportTab = 'all';
  static const _supportInbox = 'inbox-customer-support';

  CustomerSeen? _seen;

  @override
  void initState() {
    super.initState();
    final ses = context.read<Session>();
    _seen = CustomerSeen.of(ses.repo, changes: ses.lastChange)..addListener(_onSeen);
    _f = _load();
  }

  void _onSeen() { if (mounted) setState(() {}); }

  @override
  void dispose() {
    _seen?.dispose();
    super.dispose();
  }

  Future<_InboxData> _load() async {
    final repo = context.read<Session>().repo;
    final enabled = await repo.chatEnabled();
    if (!enabled) {
      return _InboxData(enabled: false, inboxes: const [], threads: const [], channels: const [], dms: const []);
    }
    final inboxes = await repo.chatInboxes();
    final personal = inboxes.cast<Map<String, dynamic>?>().firstWhere(
          (i) => i?['kind'] == 'PERSONAL',
          orElse: () => inboxes.isNotEmpty ? inboxes.first : null,
        );
    // Open the Customer support inbox first when it has unread website / portal chats and the personal inbox has none.
    final support = inboxes.cast<Map<String, dynamic>?>().firstWhere((i) => i?['id'] == 'inbox-customer-support', orElse: () => null);
    final supportFirst = support != null && ((support['unread'] as num?) ?? 0) > 0 && ((personal?['unread'] as num?) ?? 0) == 0;
    final id = _inboxId ?? (supportFirst ? support['id'] as String? : personal?['id'] as String?);
    _inboxId = id;
    final threads = id == null ? <Map<String, dynamic>>[] : await repo.inboxConversations(id);
    _seen?.track(threads.where((t) => t['kind'] == 'CUSTOMER_SUPPORT').map((t) => t['customerId'] as String?));
    var channels = <Map<String, dynamic>>[];
    var dms = <Map<String, dynamic>>[];
    try {
      final internal = await repo.internalChat();
      channels = ((internal['channels'] as List?) ?? const []).whereType<Map>().map((e) => Map<String, dynamic>.from(e)).toList();
      dms = ((internal['dms'] as List?) ?? const []).whereType<Map>().map((e) => Map<String, dynamic>.from(e)).toList();
    } catch (_) {}
    return _InboxData(enabled: true, inboxes: inboxes, threads: threads, channels: channels, dms: dms);
  }

  void _reload() => setState(() => _f = _load());

  Future<void> _openInternal(BuildContext c, Map<String, dynamic> item) async {
    await Navigator.push(
      c,
      MaterialPageRoute(
        builder: (_) => InternalChatScreen(
          conversationId: item['id'] as String,
          title: (item['title'] as String?) ?? (item['leadRef'] as String?),
        ),
      ),
    );
    _reload();
  }

  Future<void> _newDm(BuildContext c) async {
    final l = c.l10n;
    final repo = c.read<Session>().repo;
    List<Map<String, dynamic>> people = const [];
    try {
      people = await repo.chatDirectory();
    } catch (e) {
      if (c.mounted) ScaffoldMessenger.of(c).showSnackBar(SnackBar(content: Text('$e')));
      return;
    }
    if (!c.mounted) return;
    final picked = <String>{};
    final go = await showDialog<bool>(
      context: c,
      builder: (d) => StatefulBuilder(
        builder: (d, setD) => AlertDialog(
          title: Text(l.newMessage),
          content: SizedBox(
            width: 360,
            height: 360,
            child: ListView(
              children: [
                for (final p in people)
                  CheckboxListTile(
                    dense: true,
                    value: picked.contains(p['id']),
                    title: Text((p['name'] as String?) ?? ''),
                    subtitle: Text((p['role'] as String?) ?? ''),
                    onChanged: (v) => setD(() {
                      final id = p['id'] as String;
                      if (v == true) {
                        picked.add(id);
                      } else {
                        picked.remove(id);
                      }
                    }),
                  ),
              ],
            ),
          ),
          actions: [
            TextButton(onPressed: () => Navigator.pop(d, false), child: Text(l.cancel)),
            TextButton(onPressed: picked.isEmpty ? null : () => Navigator.pop(d, true), child: Text(l.startChat)),
          ],
        ),
      ),
    );
    if (go != true || picked.isEmpty || !c.mounted) return;
    try {
      final conv = await repo.openDm(picked.toList());
      if (!c.mounted) return;
      await Navigator.push(
        c,
        MaterialPageRoute(
          builder: (_) => InternalChatScreen(
            conversationId: conv['id'] as String,
            title: (conv['title'] as String?) ?? (conv['leadRef'] as String?),
          ),
        ),
      );
      _reload();
    } catch (e) {
      if (c.mounted) ScaffoldMessenger.of(c).showSnackBar(SnackBar(content: Text('$e')));
    }
  }

  @override
  Widget build(BuildContext context) {
    final l = context.l10n;
    return Scaffold(
      appBar: widget.embedded ? null : AppBar(title: Text(l.indiaChinaChat), actions: [
        if (context.watch<Session>().presence != null) PresenceToggle(presence: context.read<Session>().presence!),
        const LanguageSwitch(),
      ]),
      body: RefreshIndicator(
        onRefresh: () async => _reload(),
        child: AsyncView<_InboxData>(
          future: _f,
          onRetry: _reload,
          builder: (c, data) {
            if (!data.enabled) {
              return ListView(children: [Padding(padding: const EdgeInsets.all(24), child: Text(l.chatUnavailable, textAlign: TextAlign.center))]);
            }
            return ListView(children: [
              Padding(
                padding: const EdgeInsets.fromLTRB(16, 12, 16, 4),
                child: Text(l.channels, style: Theme.of(c).textTheme.titleSmall),
              ),
              if (data.channels.isEmpty)
                Padding(padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 8), child: Text(l.noChannels, style: Theme.of(c).textTheme.bodySmall))
              else
                ...data.channels.map((ch) => _internalTile(c, ch, Icons.tag)),
              Padding(
                padding: const EdgeInsets.fromLTRB(16, 12, 8, 4),
                child: Row(children: [
                  Expanded(child: Text(l.directMessages, style: Theme.of(c).textTheme.titleSmall)),
                  IconButton(tooltip: l.newMessage, onPressed: () => _newDm(c), icon: const Icon(Icons.add)),
                ]),
              ),
              if (data.dms.isEmpty)
                Padding(padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 8), child: Text(l.noDirectMessages, style: Theme.of(c).textTheme.bodySmall))
              else
                ...data.dms.map((dm) => _internalTile(c, dm, Icons.forum_outlined)),
              const Divider(),
              Padding(
                padding: const EdgeInsets.fromLTRB(16, 12, 16, 4),
                child: Text(l.myInbox, style: Theme.of(c).textTheme.titleSmall),
              ),
              ...data.inboxes.where((i) => i['kind'] == 'PERSONAL').map((i) => _inboxTile(c, l, i, personal: true)),
              Padding(
                padding: const EdgeInsets.fromLTRB(16, 12, 16, 4),
                child: Text(l.teamInboxes, style: Theme.of(c).textTheme.titleSmall),
              ),
              ...data.inboxes.where((i) => i['kind'] == 'TEAM').map((i) => _inboxTile(c, l, i)),
              const Divider(),
              if (_inboxId == _supportInbox)
                Padding(
                  padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 4),
                  child: SegmentedButton<String>(
                    key: const Key('support-tabs'),
                    segments: [
                      ButtonSegment(value: 'all', label: Text(tDel(c, 'All', '全部'))),
                      ButtonSegment(value: 'waiting', label: Text('${tDel(c, 'Waiting', '等待中')} (${data.threads.where((t) => t['waitingSince'] != null).length})')),
                      ButtonSegment(value: 'mine', label: Text(tDel(c, 'Mine', '我的'))),
                    ],
                    selected: {_supportTab},
                    onSelectionChanged: (v) => setState(() => _supportTab = v.first),
                  ),
                ),
              if (data.threads.isEmpty)
                Padding(padding: const EdgeInsets.all(24), child: Text(l.noLeads, textAlign: TextAlign.center))
              else
                ..._visible(c, data.threads).map((th) {
                  final unread = (th['unread'] as num?)?.toInt() ?? 0;
                  final kind = th['kind'] as String?;
                  final title = kind == 'CHANNEL' || kind == 'DM'
                      ? (th['title'] as String? ?? th['leadRef'] as String? ?? '')
                      : [if (kind == 'CUSTOMER_SUPPORT') siteLabel(th['sourceSite'] as String?), th['leadRef'], th['product']]
                          .whereType<String>().where((s) => s.isNotEmpty).join(' · ');
                  return ListTile(
                    leading: Stack(clipBehavior: Clip.none, children: [CircleAvatar(
                      backgroundColor: unread > 0 ? Theme.of(c).colorScheme.primary : Theme.of(c).colorScheme.primaryContainer,
                      foregroundColor: unread > 0 ? Theme.of(c).colorScheme.onPrimary : Theme.of(c).colorScheme.onPrimaryContainer,
                      child: Text(title.isEmpty ? '?' : title.characters.first.toUpperCase(), style: const TextStyle(fontWeight: FontWeight.w700)),
                    ),
                      if (kind == 'CUSTOMER_SUPPORT' && _seen?.of(th['customerId'] as String?) != null)
                        Positioned(right: -1, bottom: -1, child: Container(
                          key: Key('seen-${th['customerId']}'),
                          width: 12, height: 12,
                          decoration: BoxDecoration(
                            color: _seen!.of(th['customerId'] as String?)!.online ? const Color(0xFF16A34A) : Theme.of(c).disabledColor,
                            shape: BoxShape.circle, border: Border.all(color: Theme.of(c).colorScheme.surface, width: 2)),
                        )),
                    ]),
                    title: Text(title, style: TextStyle(fontWeight: unread > 0 ? FontWeight.w700 : FontWeight.w500)),
                    subtitle: _subtitle(c, th),
                    trailing: unread > 0
                        ? Badge(label: Text('$unread'))
                        : null,
                    onTap: () async {
                      if (kind == 'CHANNEL' || kind == 'DM') {
                        await _openInternal(c, th);
                        return;
                      }
                      if (kind == 'CUSTOMER_SUPPORT' || kind == 'SUPPLIER_EMAIL' || th['leadId'] is! String) {
                        if (th['id'] is! String) {
                          ScaffoldMessenger.of(c).showSnackBar(SnackBar(content: Text(l.chatOpenOnWeb)));
                          return;
                        }
                        await Navigator.push(c, MaterialPageRoute(builder: (_) => ConversationScreen(conversationId: th['id'] as String)));
                        _reload();
                        return;
                      }
                      await Navigator.push(
                        c,
                        MaterialPageRoute(
                          builder: (_) => ChatScreen(
                            leadId: th['leadId'] as String,
                            leadRef: th['leadRef'] as String?,
                            title: th['product'] as String?,
                          ),
                        ),
                      );
                      _reload();
                    },
                  );
                }),
            ]);
          },
        ),
      ),
    );
  }

  List<Map<String, dynamic>> _visible(BuildContext c, List<Map<String, dynamic>> all) {
    if (_inboxId != _supportInbox || _supportTab == 'all') return all;
    if (_supportTab == 'mine') {
      final me = c.read<Session>().userId;
      return all.where((t) => me != null && t['assignedTo'] == me).toList();
    }
    final w = all.where((t) => t['waitingSince'] != null).toList();
    w.sort((a, b) => '${a['waitingSince']}'.compareTo('${b['waitingSince']}'));
    return w;
  }

  Widget? _subtitle(BuildContext c, Map<String, dynamic> th) {
    final last = th['lastBody'] as String?;
    final waiting = DateTime.tryParse('${th['waitingSince'] ?? ''}')?.toLocal();
    final who = th['assignedToName'] as String?;
    final me = c.read<Session>().userId;
    final tags = [
      if (th['kind'] == 'CUSTOMER_SUPPORT' && _seen?.of(th['customerId'] as String?) != null) seenText(_seen!.of(th['customerId'] as String?)!, zh: Localizations.localeOf(c).languageCode == 'zh'),
      if (waiting != null) tDel(c, 'Waiting ${waitedFor(waiting)}', '已等待 ${waitedFor(waiting)}'),
      if (th['assignedTo'] != null) th['assignedTo'] == me ? tDel(c, 'Mine', '我的') : tDel(c, 'Taken by ${who ?? '—'}', '${who ?? '—'} 处理中'),
    ];
    if (last == null && tags.isEmpty) return null;
    return Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
      if (last != null) Text(last, maxLines: 1, overflow: TextOverflow.ellipsis),
      if (tags.isNotEmpty) Text(tags.join(' · '), style: TextStyle(fontSize: 12, color: waiting != null ? Theme.of(c).colorScheme.error : Theme.of(c).colorScheme.onSurfaceVariant)),
    ]);
  }

  Widget _internalTile(BuildContext c, Map<String, dynamic> item, IconData icon) {
    final unread = (item['unread'] as num?)?.toInt() ?? 0;
    return ListTile(
      leading: Icon(icon),
      title: Text((item['title'] as String?) ?? ''),
      subtitle: (item['lastBody'] as String?) != null ? Text('${item['lastBody']}', maxLines: 1, overflow: TextOverflow.ellipsis) : null,
      trailing: unread > 0
          ? Badge(label: Text('$unread'))
          : null,
      onTap: () => _openInternal(c, item),
    );
  }

  Widget _inboxTile(BuildContext c, AppLocalizations l, Map<String, dynamic> i, {bool personal = false}) {
    final id = i['id'] as String? ?? '';
    final unread = (i['unread'] as num?)?.toInt() ?? 0;
    final selected = id == _inboxId;
    return ListTile(
      selected: selected,
      leading: Icon(personal ? Icons.inbox_outlined : Icons.groups_outlined),
      title: Text(personal ? l.myInbox : (i['name'] as String? ?? '')),
      trailing: unread > 0
          ? Badge(label: Text('$unread'))
          : null,
      onTap: () {
        setState(() {
          _inboxId = id;
          _f = _load();
        });
      },
    );
  }
}

class _InboxData {
  _InboxData({required this.enabled, required this.inboxes, required this.threads, required this.channels, required this.dms});
  final bool enabled;
  final List<Map<String, dynamic>> inboxes, threads, channels, dms;
}
