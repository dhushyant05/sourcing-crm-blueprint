import 'dart:async';
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:image_picker/image_picker.dart';
import 'package:intl/intl.dart';
import 'package:provider/provider.dart';

import '../../data/mail/mail_api.dart';
import '../../services/downloads.dart';
import '../../services/session.dart';
import '../widgets/delete_lead.dart' show tDel;
import 'lead_detail_screen.dart';

MailApi _api(BuildContext c) => MailApi(c.read<Session>().repo.api);
String _folderLabel(BuildContext c, String f) => switch (f) {
      'INBOX' => tDel(c, 'Inbox', '收件箱'), 'STARRED' => tDel(c, 'Starred', '已加星标'), 'SENT' => tDel(c, 'Sent', '已发送'), 'DRAFTS' => tDel(c, 'Drafts', '草稿'),
      'ARCHIVE' => tDel(c, 'Archive', '归档'), 'SPAM' => tDel(c, 'Spam', '垃圾邮件'), _ => tDel(c, 'Trash', '已删除'),
    };
IconData _folderIcon(String f) => switch (f) {
      'INBOX' => Icons.inbox_outlined, 'STARRED' => Icons.star_outline, 'SENT' => Icons.send_outlined, 'DRAFTS' => Icons.drafts_outlined,
      'ARCHIVE' => Icons.archive_outlined, 'SPAM' => Icons.report_gmailerrorred_outlined, _ => Icons.delete_outline,
    };
String _short(DateTime? d) {
  if (d == null) return '';
  final l = d.toLocal(), now = DateTime.now();
  return l.year == now.year && l.month == now.month && l.day == now.day ? DateFormat.Hm().format(l) : DateFormat('d MMM').format(l);
}
String _kb(int n) => n > 1048576 ? '${(n / 1048576).toStringAsFixed(1)} MB' : '${(n / 1024).ceil()} KB';
void _snack(BuildContext c, String m) => ScaffoldMessenger.of(c).showSnackBar(SnackBar(content: Text(m)));

/// Outlook-style inbox for the company mailboxes (Zoho Mail India / Google). Plain-text reading on the phone; full HTML on the web.
class MailScreen extends StatefulWidget {
  const MailScreen({super.key, this.mailboxId, this.openThreadId, this.api});
  final String? mailboxId, openThreadId;
  /// Tests inject a fake client.
  final MailApi? api;
  @override
  State<MailScreen> createState() => _MailScreenState();
}

class _MailScreenState extends State<MailScreen> {
  late final MailApi api = widget.api ?? _api(context);
  List<MailBox>? boxes;
  bool enabled = true;
  String? boxId;
  String folder = 'INBOX', query = '';
  List<MailThreadRow>? rows;
  bool more = false, searching = false;
  Object? error;
  Timer? _poll;
  final _q = TextEditingController();

  MailBox? get box => boxes?.where((b) => b.id == boxId).firstOrNull;

  @override
  void initState() {
    super.initState();
    boxId = widget.mailboxId;
    unawaited(_loadBoxes().then((_) {
      if (widget.openThreadId != null && boxId != null && mounted) unawaited(_open(widget.openThreadId!));
    }));
    _poll = Timer.periodic(const Duration(seconds: 45), (_) { if (mounted) unawaited(_refresh()); });
  }

  @override
  void dispose() { _poll?.cancel(); _q.dispose(); super.dispose(); }

  Future<void> _loadBoxes() async {
    try {
      final r = await api.mailboxes();
      if (!mounted) return;
      setState(() { boxes = r.boxes; enabled = r.enabled; error = null; if (boxId == null || !r.boxes.any((b) => b.id == boxId)) boxId = r.boxes.firstOrNull?.id; });
      await _loadList();
    } catch (e) { if (mounted) setState(() { error = e; boxes ??= const []; }); }
  }

  Future<void> _loadList({bool append = false}) async {
    final b = boxId; if (b == null) return;
    try {
      final r = await api.threads(b, folder, q: query, offset: append ? rows?.length ?? 0 : 0);
      if (mounted) setState(() { rows = append ? [...?rows, ...r.rows] : r.rows; more = r.more; error = null; });
    } catch (e) { if (mounted) setState(() => error = e); }
  }

  Future<void> _refresh() async { await _loadBoxes(); }

  Future<void> _syncNow() async {
    final b = boxId; if (b == null) return;
    try { await api.sync(b); } catch (e) { if (mounted) _snack(context, '$e'); }
    await _refresh();
  }

  Future<void> _open(String threadId) async {
    final b = box; if (b == null) return;
    await Navigator.push(context, MaterialPageRoute(builder: (_) => MailThreadScreen(api: api, box: b, threadId: threadId)));
    if (mounted) unawaited(_refresh());
  }

  Future<void> _compose() async {
    final b = box; if (b == null) return;
    final sent = await Navigator.push<bool>(context, MaterialPageRoute(builder: (_) => MailComposeScreen(api: api, box: b)));
    if (sent == true && mounted) { _snack(context, tDel(context, 'Sent from ${b.address}', '已从 ${b.address} 发送')); unawaited(_refresh()); }
  }

  @override
  Widget build(BuildContext context) {
    final cs = Theme.of(context).colorScheme;
    if (boxes == null) return Scaffold(appBar: AppBar(title: Text(tDel(context, 'Mail', '邮件'))), body: const Center(child: CircularProgressIndicator()));
    if (!enabled || boxes!.isEmpty || !boxes!.any((b) => b.connected)) {
      return Scaffold(appBar: AppBar(title: Text(tDel(context, 'Mail', '邮件'))), body: ListView(padding: const EdgeInsets.all(32), children: [
        Icon(Icons.mark_email_unread_outlined, size: 48, color: cs.primary),
        const SizedBox(height: 12),
        Text(tDel(context, 'Source Easy email is not set up yet', '公司邮箱尚未设置'), key: const Key('mail-setup'), textAlign: TextAlign.center, style: Theme.of(context).textTheme.titleMedium),
        const SizedBox(height: 8),
        Text(tDel(context, 'The super admin connects the company mailboxes (Zoho Mail or Google) in the web app: Settings → Mailboxes. Your mailbox appears here once it is added.',
            '超级管理员需在网页端 设置 → 邮箱 中连接公司邮箱（Zoho Mail 或 Google）。添加后您的邮箱会显示在这里。'), textAlign: TextAlign.center),
        if (error != null) Padding(padding: const EdgeInsets.only(top: 12), child: Text('$error', textAlign: TextAlign.center, style: TextStyle(color: cs.error))),
      ]));
    }
    final b = box!;
    return Scaffold(
      appBar: AppBar(
        title: searching
            ? TextField(key: const Key('mail-search'), controller: _q, autofocus: true, textInputAction: TextInputAction.search,
                decoration: InputDecoration(hintText: tDel(context, 'Search mail', '搜索邮件'), border: InputBorder.none),
                onSubmitted: (v) { setState(() { query = v.trim(); rows = null; }); unawaited(_loadList()); })
            : InkWell(
                key: const Key('mail-box-picker'),
                onTap: boxes!.length < 2 ? null : () => _pickBox(context),
                child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                  Row(mainAxisSize: MainAxisSize.min, children: [Flexible(child: Text(_folderLabel(context, folder), overflow: TextOverflow.ellipsis)), if (boxes!.length > 1) const Icon(Icons.arrow_drop_down)]),
                  Text(b.address, style: Theme.of(context).textTheme.bodySmall),
                ]),
              ),
        actions: [
          IconButton(icon: Icon(searching ? Icons.close : Icons.search), tooltip: tDel(context, 'Search', '搜索'), onPressed: () {
            setState(() { searching = !searching; if (!searching && query.isNotEmpty) { query = ''; _q.clear(); rows = null; unawaited(_loadList()); } });
          }),
          IconButton(icon: const Icon(Icons.refresh), tooltip: tDel(context, 'Check for new mail', '检查新邮件'), onPressed: _syncNow),
        ],
      ),
      body: Column(children: [
        SizedBox(height: 52, child: ListView(scrollDirection: Axis.horizontal, padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 8), children: [
          for (final f in mailFolders) Padding(padding: const EdgeInsets.only(right: 6), child: ChoiceChip(
            key: Key('folder-$f'),
            avatar: Icon(_folderIcon(f), size: 16),
            label: Text(f == 'INBOX' && b.unread > 0 ? '${_folderLabel(context, f)} ${b.unread}' : _folderLabel(context, f)),
            selected: folder == f,
            onSelected: (_) { setState(() { folder = f; rows = null; }); unawaited(_loadList()); },
          )),
        ])),
        if (b.syncError != null) MaterialBanner(content: Text(tDel(context, '${b.syncError}. Ask the super admin to check the mailbox login.', '${b.syncError}。请超级管理员检查邮箱登录。')), actions: const [SizedBox.shrink()]),
        Expanded(child: RefreshIndicator(onRefresh: _syncNow, child: rows == null
            ? ListView(children: const [Padding(padding: EdgeInsets.all(32), child: Center(child: CircularProgressIndicator()))])
            : rows!.isEmpty
                ? ListView(children: [Padding(padding: const EdgeInsets.all(32), child: Center(child: Text(query.isNotEmpty ? tDel(context, 'No messages match your search.', '没有匹配的邮件。') : tDel(context, 'Nothing here.', '这里没有邮件。'))))])
                : ListView.separated(
                    itemCount: rows!.length + (more ? 1 : 0),
                    separatorBuilder: (_, _) => const Divider(height: 1),
                    itemBuilder: (c, i) {
                      if (i == rows!.length) return TextButton(onPressed: () => _loadList(append: true), child: Text(tDel(c, 'Load more', '加载更多')));
                      final t = rows![i];
                      final bold = t.unread ? FontWeight.w700 : FontWeight.normal;
                      final who = folder == 'SENT' || folder == 'DRAFTS' ? '${tDel(c, 'To', '收件人')}: ${t.to.map((a) => a.label).join(', ')}' : t.from;
                      return ListTile(
                        key: Key('thread-${t.threadId}'),
                        leading: CircleAvatar(backgroundColor: t.unread ? cs.primaryContainer : cs.surfaceContainerHighest, child: Text(who.isEmpty ? '?' : who.characters.first.toUpperCase())),
                        title: Row(children: [
                          Expanded(child: Text(who, maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(fontWeight: bold))),
                          if (t.count > 1) Text(' ${t.count}', style: Theme.of(c).textTheme.bodySmall),
                          const SizedBox(width: 6),
                          Text(_short(t.date), style: Theme.of(c).textTheme.bodySmall),
                        ]),
                        subtitle: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                          Text(t.subject, maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(fontWeight: bold, color: cs.onSurface)),
                          Row(children: [
                            Expanded(child: Text(t.snippet, maxLines: 1, overflow: TextOverflow.ellipsis)),
                            if (t.hasAttachments) const Icon(Icons.attach_file, size: 14),
                            if (t.starred) const Icon(Icons.star, size: 14, color: Colors.amber),
                            if (t.status == 'FAILED' || t.status == 'BOUNCED') Padding(padding: const EdgeInsets.only(left: 4), child: Text(t.status == 'FAILED' ? tDel(c, 'Failed', '失败') : tDel(c, 'Bounced', '退回'), style: TextStyle(color: cs.error, fontSize: 11))),
                            if (t.customer) Padding(padding: const EdgeInsets.only(left: 4), child: Text(tDel(c, 'Customer', '客户'), style: const TextStyle(color: Colors.green, fontSize: 11))),
                          ]),
                        ]),
                        onTap: () => _open(t.threadId),
                      );
                    },
                  ))),
      ]),
      floatingActionButton: FloatingActionButton.extended(key: const Key('mail-compose'), onPressed: _compose, icon: const Icon(Icons.edit_outlined), label: Text(tDel(context, 'New', '写邮件'))),
    );
  }

  Future<void> _pickBox(BuildContext context) async {
    final id = await showModalBottomSheet<String>(context: context, builder: (c) => SafeArea(child: ListView(shrinkWrap: true, children: [
      for (final x in boxes!) ListTile(
        leading: Icon(x.kind == 'PERSONAL' ? Icons.person_outline : Icons.group_outlined),
        title: Text(x.displayName), subtitle: Text(x.address), selected: x.id == boxId,
        trailing: x.unread > 0 ? Badge(label: Text('${x.unread}')) : null,
        onTap: () => Navigator.pop(c, x.id),
      ),
    ])));
    if (id != null && id != boxId) { setState(() { boxId = id; folder = 'INBOX'; rows = null; }); unawaited(_loadList()); }
  }
}

class MailThreadScreen extends StatefulWidget {
  const MailThreadScreen({super.key, required this.api, required this.box, required this.threadId});
  final MailApi api;
  final MailBox box;
  final String threadId;
  @override
  State<MailThreadScreen> createState() => _MailThreadScreenState();
}

class _MailThreadScreenState extends State<MailThreadScreen> {
  MailThread? t;
  Object? error;

  @override
  void initState() { super.initState(); unawaited(_load()); }

  Future<void> _load() async {
    try {
      final r = await widget.api.thread(widget.box.id, widget.threadId);
      if (!mounted) return;
      setState(() { t = r; error = null; });
      if (r.messages.any((m) => !m.seen)) unawaited(widget.api.act(widget.box.id, widget.threadId, 'read').catchError((_) {}));
    } catch (e) { if (mounted) setState(() => error = e); }
  }

  Future<void> _act(String action, {String? folder, String? scope, String? done}) async {
    try {
      await widget.api.act(widget.box.id, widget.threadId, action, folder: folder, scope: scope);
      if (!mounted) return;
      if (done != null) { _snack(context, done); Navigator.pop(context); } else { unawaited(_load()); }
    } catch (e) { if (mounted) _snack(context, '$e'); }
  }

  Future<void> _reply(MailMessage m, String mode) async {
    final sent = await Navigator.push<bool>(context, MaterialPageRoute(builder: (_) => MailComposeScreen(api: widget.api, box: widget.box, replyTo: m, mode: mode)));
    if (sent == true && mounted) { _snack(context, tDel(context, 'Sent from ${widget.box.address}', '已从 ${widget.box.address} 发送')); unawaited(_load()); }
  }

  Future<void> _download(MailAttachment a) async {
    try { final bytes = await widget.api.attachment(a); await Downloads.save(bytes, a.name, mime: a.mime); }
    catch (e) { if (mounted) _snack(context, '$e'); }
  }

  @override
  Widget build(BuildContext context) {
    final cs = Theme.of(context).colorScheme;
    final x = t;
    final folders = x?.messages.map((m) => m.folder).toSet() ?? const <String>{};
    final inTrash = folders.length == 1 && (folders.first == 'TRASH' || folders.first == 'SPAM');
    final starred = x?.messages.any((m) => m.starred) ?? false;
    return Scaffold(
      appBar: AppBar(actions: x == null ? null : [
        IconButton(key: const Key('mail-archive'), tooltip: tDel(context, 'Archive', '归档'), icon: const Icon(Icons.archive_outlined), onPressed: () => _act('move', folder: 'ARCHIVE', done: tDel(context, 'Archived', '已归档'))),
        IconButton(tooltip: tDel(context, 'Trash', '删除'), icon: const Icon(Icons.delete_outline), onPressed: inTrash
            ? () async { final ok = await showDialog<bool>(context: context, builder: (c) => AlertDialog(content: Text(tDel(c, 'Delete forever? This also removes it from the mail server.', '永久删除？邮件服务器上的副本也会删除。')),
                actions: [TextButton(onPressed: () => Navigator.pop(c, false), child: Text(tDel(c, 'Cancel', '取消'))), TextButton(onPressed: () => Navigator.pop(c, true), child: Text(tDel(c, 'Delete', '删除')))]));
                if (ok == true && context.mounted) await _act('delete', scope: folders.first, done: tDel(context, 'Deleted', '已删除')); }
            : () => _act('move', folder: 'TRASH', done: tDel(context, 'Moved to Trash', '已移至已删除'))),
        IconButton(tooltip: tDel(context, 'Star', '星标'), icon: Icon(starred ? Icons.star : Icons.star_outline, color: starred ? Colors.amber : null), onPressed: () => _act(starred ? 'unstar' : 'star')),
        PopupMenuButton<String>(onSelected: (v) => switch (v) {
              'unread' => _act('unread', done: tDel(context, 'Marked unread', '已标为未读')),
              'spam' => _act('move', folder: 'SPAM', done: tDel(context, 'Moved to Spam', '已移至垃圾邮件')),
              _ => _act('move', folder: 'INBOX', done: tDel(context, 'Moved to Inbox', '已移至收件箱')),
            },
            itemBuilder: (c) => [
              PopupMenuItem(value: 'unread', child: Text(tDel(c, 'Mark unread', '标为未读'))),
              if (!folders.contains('SPAM')) PopupMenuItem(value: 'spam', child: Text(tDel(c, 'Report spam', '标为垃圾邮件'))),
              if (!folders.contains('INBOX')) PopupMenuItem(value: 'inbox', child: Text(tDel(c, 'Move to Inbox', '移至收件箱'))),
            ]),
      ]),
      body: x == null
          ? Center(child: error != null ? Text('$error') : const CircularProgressIndicator())
          : RefreshIndicator(onRefresh: _load, child: ListView(padding: const EdgeInsets.all(12), children: [
              Text(x.subject, key: const Key('mail-subject'), style: Theme.of(context).textTheme.titleLarge),
              if (x.customerName != null || x.leadId != null) Padding(padding: const EdgeInsets.only(top: 8), child: Wrap(spacing: 8, children: [
                if (x.customerName != null) Chip(avatar: const Icon(Icons.person_outline, size: 16), label: Text('${tDel(context, 'Customer', '客户')} · ${x.customerName}')),
                if (x.leadId != null) ActionChip(avatar: const Icon(Icons.assignment_outlined, size: 16), label: Text('${tDel(context, 'Lead', '询盘')} ${x.leadRef ?? ''}'),
                    onPressed: () => Navigator.push(context, MaterialPageRoute(builder: (_) => LeadDetailScreen(leadId: x.leadId!)))),
              ])),
              const SizedBox(height: 8),
              for (final (i, m) in x.messages.indexed) _MessageCard(m: m, initiallyOpen: i == x.messages.length - 1 || !m.seen, onReply: (mode) => _reply(m, mode), onDownload: _download, cs: cs),
            ])),
    );
  }
}

class _MessageCard extends StatefulWidget {
  const _MessageCard({required this.m, required this.initiallyOpen, required this.onReply, required this.onDownload, required this.cs});
  final MailMessage m;
  final bool initiallyOpen;
  final void Function(String mode) onReply;
  final void Function(MailAttachment) onDownload;
  final ColorScheme cs;
  @override
  State<_MessageCard> createState() => _MessageCardState();
}

class _MessageCardState extends State<_MessageCard> {
  late bool open = widget.initiallyOpen;
  @override
  Widget build(BuildContext context) {
    final m = widget.m, cs = widget.cs;
    final when = m.date == null ? '' : '${DateFormat('d MMM y, HH:mm').format(m.date!.toLocal())} ${DateTime.now().timeZoneName}';
    return Card(margin: const EdgeInsets.only(bottom: 10), child: InkWell(onTap: () => setState(() => open = !open), child: Padding(padding: const EdgeInsets.all(12), child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
      Row(children: [
        CircleAvatar(radius: 16, child: Text(m.from.label.isEmpty ? '?' : m.from.label.characters.first.toUpperCase())),
        const SizedBox(width: 10),
        Expanded(child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Text(m.from.label, style: const TextStyle(fontWeight: FontWeight.w600)),
          Text(open ? '${tDel(context, 'To', '收件人')} ${m.to.join(', ')}${m.cc.isEmpty ? '' : ' · Cc ${m.cc.join(', ')}'}' : m.text.replaceAll('\n', ' '), maxLines: open ? 3 : 1, overflow: TextOverflow.ellipsis, style: Theme.of(context).textTheme.bodySmall),
        ])),
        Text(when, style: Theme.of(context).textTheme.bodySmall),
      ]),
      if (open) ...[
        if (m.status == 'FAILED') Padding(padding: const EdgeInsets.only(top: 8), child: Text('${tDel(context, 'Not sent', '发送失败')}: ${m.error ?? ''}', style: TextStyle(color: cs.error))),
        if (m.status == 'BOUNCED') Padding(padding: const EdgeInsets.only(top: 8), child: Text('${tDel(context, 'Bounced', '被退回')}: ${m.error ?? ''}', style: TextStyle(color: cs.error))),
        if (m.spam) Padding(padding: const EdgeInsets.only(top: 8), child: Text(tDel(context, 'This message looks like spam. Be careful with links and attachments.', '此邮件疑似垃圾邮件，请谨慎打开链接和附件。'), style: const TextStyle(color: Colors.orange))),
        const SizedBox(height: 10),
        SelectableText(m.text.isEmpty ? tDel(context, '(no text)', '（无正文）') : m.text, key: Key('mail-body-${m.id}')),
        if (m.attachments.isNotEmpty) Padding(padding: const EdgeInsets.only(top: 10), child: Wrap(spacing: 8, runSpacing: 6, children: [
          for (final a in m.attachments) ActionChip(avatar: const Icon(Icons.attach_file, size: 16), label: Text('${a.name} · ${_kb(a.size)}'), onPressed: () => widget.onDownload(a)),
        ])),
        if (m.folder != 'DRAFTS') Padding(padding: const EdgeInsets.only(top: 10), child: Wrap(spacing: 8, children: [
          OutlinedButton.icon(key: Key('reply-${m.id}'), onPressed: () => widget.onReply('reply'), icon: const Icon(Icons.reply, size: 18), label: Text(tDel(context, 'Reply', '回复'))),
          if (m.to.length + m.cc.length > 1) OutlinedButton.icon(onPressed: () => widget.onReply('replyAll'), icon: const Icon(Icons.reply_all, size: 18), label: Text(tDel(context, 'Reply all', '全部回复'))),
          OutlinedButton.icon(onPressed: () => widget.onReply('forward'), icon: const Icon(Icons.forward, size: 18), label: Text(tDel(context, 'Forward', '转发'))),
        ])),
      ],
    ]))));
  }
}

class MailComposeScreen extends StatefulWidget {
  const MailComposeScreen({super.key, required this.api, required this.box, this.replyTo, this.mode = 'new'});
  final MailApi api;
  final MailBox box;
  final MailMessage? replyTo;
  /// new / reply / replyAll / forward
  final String mode;
  @override
  State<MailComposeScreen> createState() => _MailComposeScreenState();
}

class _MailComposeScreenState extends State<MailComposeScreen> {
  final to = TextEditingController(), cc = TextEditingController(), subject = TextEditingController(), body = TextEditingController();
  final files = <String>[];
  late final keepAtts = <String>{...?widget.replyTo?.attachments.map((a) => a.id)};
  bool busy = false, showCc = false;
  String? error;

  @override
  void initState() {
    super.initState();
    final m = widget.replyTo;
    if (m != null) {
      final s = m.subject;
      if (widget.mode == 'forward') {
        subject.text = RegExp(r'^fwd?:', caseSensitive: false).hasMatch(s) ? s : 'Fwd: $s';
      } else {
        subject.text = RegExp(r'^re:', caseSensitive: false).hasMatch(s) ? s : 'Re: $s';
        to.text = m.folder == 'SENT' ? m.to.map((a) => a.email).join(', ') : m.from.email;
        if (widget.mode == 'replyAll') {
          cc.text = [...m.to, ...m.cc].map((a) => a.email).where((e) => e != widget.box.address && e != m.from.email).join(', ');
          showCc = cc.text.isNotEmpty;
        }
      }
    }
    unawaited(widget.api.signature().then((h) {
      final sig = mailHtmlToText(h);
      if (!mounted) return;
      final quote = m == null ? '' : widget.mode == 'forward'
          ? '\n\n---------- Forwarded message ----------\nFrom: ${m.from}\nSubject: ${m.subject}\n\n${m.text}'
          : '\n\nOn ${m.date == null ? '' : DateFormat('d MMM y, HH:mm').format(m.date!.toLocal())}, ${m.from} wrote:\n${m.text.split('\n').map((l) => '> $l').join('\n')}';
      body.text = '\n${sig.isEmpty ? '' : '\n--\n$sig'}$quote';
      body.selection = const TextSelection.collapsed(offset: 0);
    }).catchError((_) {}));
  }

  @override
  void dispose() { for (final c in [to, cc, subject, body]) { c.dispose(); } super.dispose(); }

  Future<void> _attach() async {
    final picked = await ImagePicker().pickMultiImage();
    var total = 0; for (final f in files) { total += await File(f).length(); }
    for (final f in picked) {
      final n = await File(f.path).length();
      if (n > mailMaxFileBytes || total + n > mailMaxTotalBytes) { if (mounted) _snack(context, tDel(context, '${f.name} is too large (10 MB each, 20 MB per message)', '${f.name} 太大（单个 10 MB，每封 20 MB）')); continue; }
      total += n; files.add(f.path);
    }
    if (mounted) setState(() {});
  }

  Future<void> _send() async {
    if (to.text.trim().isEmpty) { setState(() => error = tDel(context, 'Add at least one recipient', '请至少填写一个收件人')); return; }
    setState(() { busy = true; error = null; });
    try {
      final m = widget.replyTo;
      await widget.api.send(mailbox: widget.box.id, to: to.text.trim(), cc: cc.text.trim(), subject: subject.text.trim(), text: body.text,
          replyToId: m != null && widget.mode != 'forward' ? m.id : null,
          forwardMessageId: m != null && widget.mode == 'forward' ? m.id : null, forwardAttIds: keepAtts.toList(), files: files);
      if (mounted) Navigator.pop(context, true);
    } catch (e) { if (mounted) setState(() { busy = false; error = '$e'; }); }
  }

  @override
  Widget build(BuildContext context) {
    final fwd = widget.mode == 'forward' ? widget.replyTo : null;
    return Scaffold(
      appBar: AppBar(title: Text(widget.mode == 'new' ? tDel(context, 'New message', '新邮件') : widget.mode == 'forward' ? tDel(context, 'Forward', '转发') : tDel(context, 'Reply', '回复')), actions: [
        IconButton(tooltip: tDel(context, 'Attach photos', '添加图片'), icon: const Icon(Icons.attach_file), onPressed: busy ? null : _attach),
        IconButton(key: const Key('mail-send'), tooltip: tDel(context, 'Send', '发送'), icon: busy ? const SizedBox(width: 20, height: 20, child: CircularProgressIndicator(strokeWidth: 2)) : const Icon(Icons.send), onPressed: busy ? null : _send),
      ]),
      body: ListView(padding: const EdgeInsets.symmetric(horizontal: 16), children: [
        ListTile(contentPadding: EdgeInsets.zero, dense: true, title: Text('${tDel(context, 'From', '发件人')}: ${widget.box.displayName} <${widget.box.address}>')),
        TextField(key: const Key('mail-to'), controller: to, keyboardType: TextInputType.emailAddress, decoration: InputDecoration(labelText: tDel(context, 'To', '收件人'),
            suffixIcon: showCc ? null : TextButton(onPressed: () => setState(() => showCc = true), child: const Text('Cc')))),
        if (showCc) TextField(controller: cc, keyboardType: TextInputType.emailAddress, decoration: const InputDecoration(labelText: 'Cc')),
        TextField(key: const Key('mail-subject-input'), controller: subject, decoration: InputDecoration(labelText: tDel(context, 'Subject', '主题'))),
        const SizedBox(height: 8),
        TextField(key: const Key('mail-body-input'), controller: body, minLines: 8, maxLines: null, keyboardType: TextInputType.multiline, decoration: InputDecoration(hintText: tDel(context, 'Write your message', '输入邮件内容'), border: InputBorder.none)),
        if (fwd != null && fwd.attachments.isNotEmpty) Wrap(spacing: 6, children: [
          for (final a in fwd.attachments) FilterChip(label: Text(a.name), selected: keepAtts.contains(a.id), onSelected: (v) => setState(() => v ? keepAtts.add(a.id) : keepAtts.remove(a.id))),
        ]),
        if (files.isNotEmpty) Wrap(spacing: 6, children: [
          for (final f in files) InputChip(avatar: const Icon(Icons.image_outlined, size: 16), label: Text(f.split('/').last), onDeleted: () => setState(() => files.remove(f))),
        ]),
        if (error != null) Padding(padding: const EdgeInsets.symmetric(vertical: 8), child: Text(error!, style: TextStyle(color: Theme.of(context).colorScheme.error))),
        Padding(padding: const EdgeInsets.symmetric(vertical: 12), child: Text(tDel(context, 'Nothing is sent until you tap Send. A copy is kept in the Sent folder.', '点击发送前不会发出。已发送文件夹会保留副本。'), style: Theme.of(context).textTheme.bodySmall)),
      ]),
    );
  }
}

/// Deep link for an email notification (detail = `mail:<mailboxId>:<threadId>`).
Widget mailTarget(String? detail) {
  final p = (detail ?? '').split(':');
  return p.length >= 3 && p[0] == 'mail' ? MailScreen(mailboxId: p[1], openThreadId: p.sublist(2).join(':')) : const MailScreen();
}

/// "Mail" row on the More tab with the unread count; hidden until the super admin sets up email (always shown to them).
class MailTile extends StatefulWidget {
  const MailTile({super.key, this.api});
  final MailApi? api;
  @override
  State<MailTile> createState() => _MailTileState();
}

class _MailTileState extends State<MailTile> {
  ({bool enabled, bool configured, int unread, bool superAdmin})? st;
  @override
  void initState() { super.initState(); unawaited(_load()); }
  Future<void> _load() async {
    try { final r = await (widget.api ?? _api(context)).status(); if (mounted) setState(() => st = r); } catch (_) {}
  }
  @override
  Widget build(BuildContext context) {
    final s = st;
    if (s == null || (!s.configured && !s.superAdmin)) return const SizedBox.shrink();
    return ListTile(
      key: const Key('more-mail'),
      leading: Badge(isLabelVisible: s.unread > 0, label: Text('${s.unread}'), child: const Icon(Icons.mail_outline)),
      title: Text(tDel(context, 'Mail', '邮件')),
      trailing: const Icon(Icons.chevron_right),
      onTap: () async { await Navigator.push(context, MaterialPageRoute(builder: (_) => MailScreen(api: widget.api))); unawaited(_load()); },
    );
  }
}
