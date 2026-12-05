import 'dart:async';

import 'dart:io';

import 'package:flutter/material.dart';
import 'package:image_picker/image_picker.dart';
import 'package:intl/intl.dart';
import 'package:provider/provider.dart';

import '../../l10n/l10n.dart';
import '../../services/chat_outbox.dart';
import '../../services/customer_seen.dart';
import '../../services/notifications.dart';
import '../../services/session.dart';
import '../widgets/delete_lead.dart' show tDel;
import '../widgets/chat_kit.dart';
import 'chat_screen.dart';
import 'lead_detail_screen.dart';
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

/// "4 min", "2 h 5 min", "3 d" since [since].
String waitedFor(DateTime since, [DateTime? now]) {
  final d = (now ?? DateTime.now()).difference(since);
  if (d.inMinutes < 1) return '<1 min';
  if (d.inHours < 1) return '${d.inMinutes} min';
  if (d.inDays < 1) return '${d.inHours} h ${d.inMinutes % 60} min';
  return '${d.inDays} d';
}

/// Customer support (website, portal, Fortune Engineering embed) or supplier email thread, answerable from the app:
/// visitor header (site, product, contact, claim, convert to lead), canned replies, photo/PDF attachments, internal notes,
/// offline queue with sending / sent / failed, mute. Server-side access rules decide who can open it (never China).
class SupportChatScreen extends StatefulWidget {
  const SupportChatScreen({super.key, required this.conversationId, this.initial, this.pollEvery = const Duration(seconds: 5), this.outbox, this.picker});
  final String conversationId;
  final Map<String, dynamic>? initial;
  final Duration pollEvery;
  final ChatOutbox? outbox;
  final ImagePicker? picker;
  @override
  State<SupportChatScreen> createState() => _SupportChatScreenState();
}

class _SupportChatScreenState extends State<SupportChatScreen> {
  final _input = TextEditingController();
  Map<String, dynamic>? _d;
  String? _error;
  bool _internal = false, _busy = false;
  final List<String> _files = [];
  Timer? _poll;
  DateTime _lastTyping = DateTime.fromMillisecondsSinceEpoch(0);
  String? _lastReadId;
  late final ChatOutbox _outbox;
  late final bool _ownOutbox;
  CustomerSeen? _seen;

  @override
  void initState() {
    super.initState();
    final repo = context.read<Session>().repo;
    _ownOutbox = widget.outbox == null && ChatOutbox.instance == null;
    _outbox = widget.outbox ?? ChatOutbox.instance ?? ChatOutbox(() => repo);
    _outbox.addListener(_onOutbox);
    _d = widget.initial;
    final ses = context.read<Session>();
    _seen = CustomerSeen.of(ses.repo, changes: ses.lastChange)..addListener(_onSeen);
    _trackSeen();
    _markRead();
    if (_d == null) _refresh();
    _poll = Timer.periodic(widget.pollEvery, (_) => _refresh());
    unawaited(NotificationCenter.cancelChatAlert(widget.conversationId));
  }

  int _pendingSeen = 0;
  void _onOutbox() {
    if (!mounted) return;
    final n = _outbox.forConversation(widget.conversationId).length;
    final delivered = n < _pendingSeen;
    _pendingSeen = n;
    setState(() {});
    if (delivered) unawaited(_refresh()); // a queued reply reached the server: show the real message
  }

  List<Map<String, dynamic>> get _msgs =>
      ((_d?['messages'] as List?) ?? const []).whereType<Map>().map((e) => Map<String, dynamic>.from(e)).toList();

  Future<void> _refresh() async {
    try {
      final d = await context.read<Session>().repo.conversation(widget.conversationId);
      if (!mounted) return;
      setState(() { _d = d; _error = null; });
      _trackSeen();
      _markRead();
      unawaited(_outbox.kick());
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
    if (text.isEmpty && _files.isEmpty) return;
    final files = List<String>.of(_files);
    _input.clear();
    setState(_files.clear);
    await _outbox.send(widget.conversationId, text, internal: _internal, paths: files);
  }

  Future<void> _act(Future<void> Function() f) async {
    if (_busy) return;
    setState(() => _busy = true);
    try { await f(); } catch (e) {
      if (mounted) ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text('$e')));
    } finally { if (mounted) setState(() => _busy = false); }
  }

  Future<void> _claim({bool release = false}) => _act(() async {
        final d = await context.read<Session>().repo.claimConversation(widget.conversationId, release: release);
        if (mounted) setState(() => _d = {...?_d, ...d});
      });

  Future<void> _mute(bool muted) => _act(() async {
        final m = await context.read<Session>().repo.muteConversation(widget.conversationId, muted);
        if (!mounted) return;
        setState(() => _d = {...?_d, 'muted': m});
        ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(m ? tDel(context, 'Muted: no alerts for this chat', '已静音：此聊天不再提醒') : tDel(context, 'Alerts on for this chat', '已开启此聊天提醒'))));
      });

  Future<void> _convert() async {
    final ok = await showDialog<bool>(context: context, builder: (c) => AlertDialog(
      title: Text(tDel(c, 'Convert to lead?', '转为线索？')),
      content: Text(tDel(c, 'Creates a sourcing lead from this chat and tells the customer its reference.', '根据此聊天创建询盘线索，并告知客户编号。')),
      actions: [TextButton(onPressed: () => Navigator.pop(c, false), child: Text(c.l10n.cancel)), FilledButton(onPressed: () => Navigator.pop(c, true), child: Text(tDel(c, 'Convert', '转换')))],
    ));
    if (ok != true) return;
    await _act(() async {
      final r = await context.read<Session>().repo.convertSupportLead(widget.conversationId);
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(tDel(context, 'Lead ${r['leadRef']} created', '已创建线索 ${r['leadRef']}'))));
      await _refresh();
    });
  }

  Future<void> _canned() async {
    List<Map<String, dynamic>> list;
    try { list = await context.read<Session>().repo.cannedReplies(); } catch (e) {
      if (mounted) ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text('$e')));
      return;
    }
    if (!mounted) return;
    final picked = await showModalBottomSheet<Map<String, dynamic>>(context: context, isScrollControlled: true, builder: (c) => _CannedSheet(list: list));
    if (picked == null) return;
    final body = '${picked['body'] ?? ''}';
    final cur = _input.text;
    _input.text = cur.trim().isEmpty ? body : '$cur\n$body';
    _input.selection = TextSelection.collapsed(offset: _input.text.length);
  }

  Future<void> _attach() async {
    final src = await showModalBottomSheet<String>(context: context, builder: (c) => SafeArea(child: Column(mainAxisSize: MainAxisSize.min, children: [
      ListTile(key: const Key('attach-gallery'), leading: const Icon(Icons.photo_library_outlined), title: Text(tDel(c, 'Photos', '照片')), onTap: () => Navigator.pop(c, 'gallery')),
      ListTile(leading: const Icon(Icons.photo_camera_outlined), title: Text(c.l10n.takePhoto), onTap: () => Navigator.pop(c, 'camera')),
    ])));
    if (src == null) return;
    final picker = widget.picker ?? ImagePicker();
    final got = src == 'gallery' ? await picker.pickMultiImage(imageQuality: 85, limit: 5) : [?await picker.pickImage(source: ImageSource.camera, imageQuality: 85)];
    final ok = <String>[];
    for (final f in got) {
      final size = await File(f.path).length().catchError((_) => 0);
      if (size > 10 * 1024 * 1024) {
        if (mounted) ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(context.l10n.fileTooBig(f.name))));
        continue;
      }
      ok.add(f.path);
    }
    if (mounted) setState(() { _files.addAll(ok); if (_files.length > 5) _files.removeRange(5, _files.length); });
  }

  @override
  void dispose() {
    _seen?.dispose();
    _poll?.cancel();
    _outbox.removeListener(_onOutbox);
    if (_ownOutbox) _outbox.dispose();
    _input.dispose();
    super.dispose();
  }

  void _onSeen() { if (mounted) setState(() {}); }
  void _trackSeen() {
    final d = _d;
    if (d != null && d['kind'] == 'CUSTOMER_SUPPORT' && d['customerId'] is String) _seen?.track([d['customerId'] as String]);
  }

  Widget _header(BuildContext context, Map<String, dynamic> d) {
    final cs = Theme.of(context).colorScheme;
    final me = context.read<Session>().userId;
    final assigned = d['assignedTo'] as String?;
    final mine = assigned != null && assigned == me;
    final waiting = DateTime.tryParse('${d['waitingSince'] ?? ''}')?.toLocal();
    final lead = d['convertedLeadRef'] as String?;
    final support = d['kind'] == 'CUSTOMER_SUPPORT';
    final contact = [d['guestEmail'], d['guestPhone']].whereType<String>().where((x) => x.isNotEmpty).join(' · ');
    return Card(
      key: const Key('visitor-header'),
      margin: const EdgeInsets.fromLTRB(8, 6, 8, 2),
      child: Padding(
        padding: const EdgeInsets.all(10),
        child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Wrap(spacing: 6, runSpacing: 4, crossAxisAlignment: WrapCrossAlignment.center, children: [
            if (support) Chip(key: const Key('site-chip'), visualDensity: VisualDensity.compact, label: Text(siteLabel(d['sourceSite'] as String?)),
                backgroundColor: d['sourceSite'] == 'fortune_engineering' ? cs.tertiaryContainer : cs.primaryContainer),
            if ((d['product'] as String?)?.isNotEmpty ?? false) Chip(visualDensity: VisualDensity.compact, avatar: const Icon(Icons.inventory_2_outlined, size: 16), label: Text('${d['product']}')),
            if (waiting != null) Chip(key: const Key('waiting-chip'), visualDensity: VisualDensity.compact, avatar: const Icon(Icons.schedule, size: 16),
                backgroundColor: cs.errorContainer, label: Text(tDel(context, 'Waiting ${waitedFor(waiting)}', '已等待 ${waitedFor(waiting)}'))),
            if (d['muted'] == true) const Icon(Icons.notifications_off_outlined, size: 18),
            if (support && _seen?.of(d['customerId'] as String?) != null) _SeenLabel(key: const Key('customer-seen'), info: _seen!.of(d['customerId'] as String?)!),
          ]),
          if (contact.isNotEmpty) Padding(padding: const EdgeInsets.only(top: 4), child: Text(contact, style: Theme.of(context).textTheme.bodySmall)),
          const SizedBox(height: 6),
          Row(children: [
            Expanded(child: Text(
              assigned == null ? tDel(context, 'Not claimed yet', '尚未认领') : mine ? tDel(context, 'You are handling this chat', '由你处理') : tDel(context, 'Handled by ${d['assignedToName'] ?? '—'}', '由 ${d['assignedToName'] ?? '—'} 处理'),
              key: const Key('claim-status'), style: Theme.of(context).textTheme.labelMedium)),
            if (support && assigned == null) FilledButton.tonalIcon(key: const Key('claim-btn'), onPressed: _busy ? null : () => _claim(), icon: const Icon(Icons.pan_tool_alt_outlined, size: 18), label: Text(tDel(context, 'Claim', '认领'))),
            if (support && mine) TextButton(key: const Key('release-btn'), onPressed: _busy ? null : () => _claim(release: true), child: Text(tDel(context, 'Release', '释放'))),
            const SizedBox(width: 6),
            if (lead != null)
              ActionChip(key: const Key('lead-chip'), avatar: const Icon(Icons.link, size: 16), label: Text(lead),
                  onPressed: () => Navigator.push(context, MaterialPageRoute(builder: (_) => LeadDetailScreen(leadId: d['convertedLeadId'] as String))))
            else if (d['canConvert'] == true)
              OutlinedButton.icon(key: const Key('convert-btn'), onPressed: _busy ? null : _convert, icon: const Icon(Icons.add_task, size: 18), label: Text(tDel(context, 'To lead', '转线索'))),
          ]),
        ]),
      ),
    );
  }

  String _dayLabel(DateTime d) {
    final now = DateTime.now();
    final today = DateTime(now.year, now.month, now.day);
    final day = DateTime(d.year, d.month, d.day);
    if (day == today) return tDel(context, 'Today', '今天');
    if (day == today.subtract(const Duration(days: 1))) return tDel(context, 'Yesterday', '昨天');
    return DateFormat('d MMM yyyy').format(d);
  }

  List<Map<String, Object?>> _thread() {
    final rows = <Map<String, Object?>>[];
    DateTime? day;
    String? prevAuthor;
    DateTime? prevAt;
    void add(Map<String, dynamic> m, OutboxItem? p) {
      final author = p != null ? 'staff' : (m['authorKind'] as String?) ?? 'staff';
      final at = p?.createdAt ?? DateTime.tryParse('${m['at'] ?? ''}')?.toLocal();
      final d = at == null ? null : DateTime(at.year, at.month, at.day);
      if (d != null && d != day) {
        rows.add({'date': _dayLabel(d)});
        day = d;
        prevAuthor = null;
      }
      final start = prevAuthor != author || (prevAt != null && at != null && at.difference(prevAt!).abs() > const Duration(minutes: 8));
      rows.add({'m': m, 'p': p, 'start': start, 'author': author});
      prevAuthor = author;
      prevAt = at;
    }
    for (final m in _msgs) { add(m, null); }
    for (final p in _outbox.forConversation(widget.conversationId)) { add(<String, dynamic>{}, p); }
    for (var i = 0; i < rows.length; i++) {
      final r = rows[i];
      if (r.containsKey('date')) continue;
      final next = i + 1 < rows.length ? rows[i + 1] : null;
      r['tail'] = next == null || next.containsKey('date') || next['author'] != r['author'];
    }
    return rows;
  }

  Widget _bubble(BuildContext c, Map<String, dynamic> m, {OutboxItem? pending, bool showTail = true, bool showAvatar = true}) {
    final cs = Theme.of(c).colorScheme;
    final author = pending != null ? 'staff' : (m['authorKind'] as String?) ?? 'staff';
    final note = pending?.internal ?? m['visibility'] == 'staff_only';
    final at = pending?.createdAt ?? DateTime.tryParse('${m['at'] ?? ''}')?.toLocal();
    final files = ((m['attachments'] as List?) ?? const []).whereType<Map>().toList();
    if (author == 'system') {
      return ChatBubble(system: true, mine: false, sender: '${m['content'] ?? ''}', child: const SizedBox.shrink());
    }
    final staff = author == 'staff';
    final api = c.read<Session>().repo.api;
    final content = pending?.content ?? '${m['content'] ?? ''}';
    final sender = pending != null
        ? (note ? tDel(c, 'You · Internal note', '你 · 内部备注') : tDel(c, 'You', '你'))
        : note ? '${m['senderName'] ?? ''} · ${tDel(c, 'Internal note', '内部备注')}' : '${m['senderName'] ?? ''}';
    Widget? status;
    if (pending != null) {
      status = Row(mainAxisSize: MainAxisSize.min, children: [
        Icon(switch (pending.state) { OutboxState.sending => Icons.schedule, OutboxState.sent => Icons.done, OutboxState.failed => Icons.error_outline },
            size: 14, color: pending.state == OutboxState.failed ? cs.error : null, key: Key('outbox-${pending.state.name}')),
        Text(' ${switch (pending.state) { OutboxState.sending => tDel(c, 'Sending', '发送中'), OutboxState.sent => tDel(c, 'Sent', '已发送'), OutboxState.failed => tDel(c, 'Failed', '失败') }}',
            style: Theme.of(c).textTheme.labelSmall),
      ]);
    } else if (staff && !note) {
      status = Icon(Icons.done_all, size: 14, color: staff ? cs.onPrimary.withValues(alpha: 0.8) : cs.onSurfaceVariant);
    }
    return ChatBubble(
      mine: staff,
      note: note,
      showTail: showTail,
      showAvatar: showAvatar && !staff,
      sender: sender,
      initials: sender,
      time: at == null ? null : DateFormat('HH:mm').format(at),
      status: status,
      child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
        if (content.trim().isNotEmpty) Text(content),
        for (final f in files)
          if ('${f['mime'] ?? ''}'.startsWith('image/') && m['id'] != null)
            Padding(padding: const EdgeInsets.only(top: 6), child: ClipRRect(borderRadius: BorderRadius.circular(12), child: Image.network(
              '${api.baseUrl}/api/chat/conversations/${Uri.encodeComponent(widget.conversationId)}/messages/${m['id']}/files/${f['id']}',
              headers: {if (api.token != null) 'Authorization': 'Bearer ${api.token}'}, height: 160, fit: BoxFit.cover,
              errorBuilder: (_, __, ___) => Text('🖼 ${f['name'] ?? ''}'))))
          else if (files.isNotEmpty && !('${f['mime'] ?? ''}'.startsWith('image/') && m['id'] != null))
            Padding(padding: const EdgeInsets.only(top: 4), child: Text('📎 ${f['name'] ?? ''}', style: Theme.of(c).textTheme.labelSmall)),
        if (pending != null && pending.paths.isNotEmpty) Text('📎 ×${pending.paths.length}', style: Theme.of(c).textTheme.labelSmall),
        if (pending?.state == OutboxState.failed)
          Row(mainAxisSize: MainAxisSize.min, children: [
            TextButton(key: const Key('outbox-retry'), onPressed: () => _outbox.retry(pending!), child: Text(c.l10n.retry)),
            TextButton(onPressed: () => _outbox.discard(pending!), child: Text(tDel(c, 'Discard', '放弃'))),
          ]),
        if (pending?.state == OutboxState.failed && pending?.rejected == false)
          Text(tDel(c, 'Offline: will retry automatically', '离线：将自动重试'), style: Theme.of(c).textTheme.labelSmall),
      ]),
    );
  }

  @override
  Widget build(BuildContext context) {
    final l = context.l10n;
    final d = _d;
    final email = d?['kind'] == 'SUPPLIER_EMAIL' || d?['channel'] == 'EMAIL';
    final title = (d?['guestName'] as String?) ?? (d?['leadRef'] as String?) ?? tDel(context, 'Customer chat', '客户聊天');
    final rows = _thread();
    return Scaffold(
      key: const Key('support-chat-screen'),
      appBar: AppBar(title: Text(title), actions: [
        if (d != null) IconButton(
          key: const Key('mute-btn'),
          tooltip: d['muted'] == true ? tDel(context, 'Unmute', '取消静音') : tDel(context, 'Mute this chat', '静音此聊天'),
          icon: Icon(d['muted'] == true ? Icons.notifications_off : Icons.notifications_active_outlined),
          onPressed: _busy ? null : () => _mute(d['muted'] != true),
        ),
      ]),
      body: Column(children: [
        if (_error != null) MaterialBanner(content: Text(_error!), actions: [TextButton(onPressed: _refresh, child: Text(l.retry))]),
        if (d != null) _header(context, d),
        Expanded(
          child: d == null
              ? const Center(child: CircularProgressIndicator())
              : ListView.builder(
                  key: const Key('support-messages'),
                  reverse: true,
                  padding: const EdgeInsets.fromLTRB(0, 8, 0, 8),
                  itemCount: rows.length,
                  itemBuilder: (c, i) {
                    final row = rows[rows.length - 1 - i];
                    if (row['date'] != null) return ChatDateSep('${row['date']}');
                    return _bubble(c, (row['m'] as Map<String, dynamic>?) ?? const {}, pending: row['p'] as OutboxItem?,
                        showTail: row['tail'] == true, showAvatar: row['start'] == true);
                  },
                ),
        ),
        if (d != null) Material(
          color: Theme.of(context).colorScheme.surface,
          elevation: 4,
          child: Padding(
            padding: const EdgeInsets.fromLTRB(8, 6, 8, 0),
            child: Column(mainAxisSize: MainAxisSize.min, children: [
              if (_files.isNotEmpty)
                Wrap(spacing: 6, children: [
                  for (final f in _files) InputChip(avatar: const Icon(Icons.image_outlined, size: 18), label: Text(f.split('/').last, overflow: TextOverflow.ellipsis),
                      onDeleted: () => setState(() => _files.remove(f))),
                ]),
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
              ChatComposer(
                leading: [
                  IconButton(key: const Key('canned-btn'), tooltip: tDel(context, 'Canned replies', '快捷回复'), onPressed: _canned, icon: const Icon(Icons.bolt_outlined)),
                  IconButton(key: const Key('attach-btn'), tooltip: tDel(context, 'Attach photos', '添加照片'), onPressed: _attach, icon: const Icon(Icons.attach_file)),
                ],
                input: TextField(
                  key: const Key('support-input'),
                  controller: _input, minLines: 1, maxLines: 4,
                  decoration: InputDecoration(hintText: l.message, isDense: true, border: InputBorder.none, enabledBorder: InputBorder.none, focusedBorder: InputBorder.none, filled: false, contentPadding: const EdgeInsets.symmetric(horizontal: 14, vertical: 10)),
                  onChanged: (_) => _typing(),
                  onSubmitted: (_) => _send(),
                ),
                send: IconButton.filled(key: const Key('support-send'), onPressed: _send, icon: const Icon(Icons.send, size: 18)),
              ),
            ]),
          ),
        ),
      ]),
    );
  }
}

class _CannedSheet extends StatefulWidget {
  const _CannedSheet({required this.list});
  final List<Map<String, dynamic>> list;
  @override
  State<_CannedSheet> createState() => _CannedSheetState();
}

class _CannedSheetState extends State<_CannedSheet> {
  String _q = '';
  @override
  Widget build(BuildContext context) {
    final q = _q.toLowerCase();
    final items = widget.list.where((c) => q.isEmpty || '${c['title']} ${c['body']}'.toLowerCase().contains(q)).toList();
    return SafeArea(child: Padding(
      padding: EdgeInsets.only(bottom: MediaQuery.of(context).viewInsets.bottom),
      child: SizedBox(height: MediaQuery.of(context).size.height * .6, child: Column(children: [
        Padding(padding: const EdgeInsets.all(12), child: TextField(key: const Key('canned-search'), autofocus: false,
            decoration: InputDecoration(prefixIcon: const Icon(Icons.search), hintText: tDel(context, 'Search canned replies', '搜索快捷回复'), isDense: true),
            onChanged: (v) => setState(() => _q = v))),
        Expanded(child: items.isEmpty
            ? Center(child: Text(tDel(context, 'No canned replies yet. Add them on the web (Chat → Canned replies).', '暂无快捷回复，可在网页版添加。'), textAlign: TextAlign.center))
            : ListView(children: [for (final c in items) ListTile(
                key: Key('canned-${c['id']}'), title: Text('${c['title'] ?? ''}'),
                subtitle: Text('${c['body'] ?? ''}', maxLines: 2, overflow: TextOverflow.ellipsis),
                onTap: () => Navigator.pop(context, c))])),
      ])),
    ));
  }
}

/// Green dot + "Online", or grey dot + "Last seen 5 min ago".
class _SeenLabel extends StatelessWidget {
  const _SeenLabel({super.key, required this.info});
  final SeenInfo info;
  @override
  Widget build(BuildContext context) {
    final zh = Localizations.localeOf(context).languageCode == 'zh';
    return Row(mainAxisSize: MainAxisSize.min, children: [
      Container(width: 9, height: 9, decoration: BoxDecoration(color: info.online ? const Color(0xFF16A34A) : Theme.of(context).disabledColor, shape: BoxShape.circle)),
      const SizedBox(width: 5),
      Text(seenText(info, zh: zh), style: Theme.of(context).textTheme.labelMedium?.copyWith(color: info.online ? const Color(0xFF15803D) : null, fontWeight: info.online ? FontWeight.w600 : null)),
    ]);
  }
}
