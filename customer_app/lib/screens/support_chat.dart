import 'dart:async';

import 'package:flutter/material.dart';

import '../api.dart';
import '../chat_kit.dart';
import '../widgets.dart';

/// Customer support chat for signed-in accounts and (with a stored visitor cookie) guests.
/// Bumped when the live stream says the support desk went Online / Offline; an open chat screen re-reads its status at once.
final ValueNotifier<int> deskSignal = ValueNotifier<int>(0);

class SupportChatScreen extends StatefulWidget {
  const SupportChatScreen({
    super.key,
    required this.api,
    required this.signedIn,
    this.productId,
    this.productSlug,
    this.productTitle,
    this.source = 'app',
  });
  final PortalApi api;
  final bool signedIn;
  final String? productId, productSlug, productTitle, source;
  @override
  State<SupportChatScreen> createState() => _SupportChatScreenState();
}

class _SupportChatScreenState extends State<SupportChatScreen> {
  Json? _desk, _conv;
  List<Json> _history = [];
  final _name = TextEditingController();
  final _email = TextEditingController();
  final _phone = TextEditingController();
  final _draft = TextEditingController();
  bool _consent = false;
  bool _busy = false;
  String? _err;
  bool _list = false;

  @override
  void initState() {
    super.initState();
    if (widget.productTitle != null) _draft.text = "I'd like to ask about ${widget.productTitle}";
    _boot();
    deskSignal.addListener(_pollDesk);
    // The stream tells us instantly; this keeps Online / Offline right even when it drops.
    _deskTimer = Timer.periodic(const Duration(seconds: 10), (_) => _pollDesk());
  }

  Timer? _deskTimer;
  bool _polling = false;
  Future<void> _pollDesk() async {
    if (_polling || !mounted) return;
    _polling = true;
    try {
      final d = await widget.api.supportStatus(portal: widget.signedIn);
      if (mounted) setState(() => _desk = {...?_desk, ...d, if (_desk?['challenge'] != null && d['challenge'] == null) 'challenge': _desk!['challenge']});
    } catch (_) {/* keep what we show */} finally { _polling = false; }
  }

  @override
  void dispose() {
    deskSignal.removeListener(_pollDesk);
    _deskTimer?.cancel();
    _name.dispose();
    _email.dispose();
    _phone.dispose();
    _draft.dispose();
    super.dispose();
  }

  Future<void> _boot() async {
    try {
      _desk = await widget.api.supportStatus(portal: widget.signedIn);
      if (widget.signedIn) {
        _history = await widget.api.portalSupportConversations();
        if (_history.length == 1) {
          _conv = await widget.api.portalSupportConversation('${_history.first['id']}');
        } else if (_history.isNotEmpty) {
          _list = true;
        }
      } else {
        _conv = await widget.api.guestConversation();
      }
      if (mounted) setState(() {});
    } on PortalError catch (e) {
      if (mounted) setState(() => _err = e.message);
    } catch (_) {
      if (mounted) setState(() => _err = 'Could not reach support right now.');
    }
  }

  Map<String, dynamic> get _product => {
        if (widget.productId != null) 'productId': widget.productId,
        if (widget.productSlug != null) 'productSlug': widget.productSlug,
        if (widget.productTitle != null) 'productTitle': widget.productTitle,
        'source': widget.source ?? 'app',
      };

  Future<void> _start() async {
    setState(() { _busy = true; _err = null; });
    try {
      if (widget.signedIn) {
        _conv = await widget.api.startPortalSupport({
          'message': _draft.text.trim(),
          ..._product,
          if (_list) 'new': true,
        });
        _history = await widget.api.portalSupportConversations();
        _list = false;
        _draft.clear();
      } else {
        if (!_consent) { setState(() { _err = 'Please agree to be contacted about this conversation.'; _busy = false; }); return; }
        final data = await widget.api.startGuestSupport({
          'name': _name.text.trim(),
          'email': _email.text.trim(),
          'phone': _phone.text.trim(),
          'consent': true,
          'message': _draft.text.trim(),
          'challenge': _desk?['challenge'],
          ..._product,
        });
        if (data['ok'] == true && data['id'] == null) {
          _draft.clear();
        } else {
          _conv = data;
          _draft.clear();
        }
      }
    } on PortalError catch (e) {
      _err = e.message;
    } catch (_) {
      _err = 'Could not start the chat.';
    }
    if (mounted) setState(() => _busy = false);
  }

  Future<void> _send() async {
    final text = _draft.text.trim();
    if (text.isEmpty || _conv == null) return;
    setState(() { _busy = true; _err = null; });
    try {
      if (widget.signedIn) {
        await widget.api.sendPortalSupport('${_conv!['id']}', text);
        _conv = await widget.api.portalSupportConversation('${_conv!['id']}');
      } else {
        await widget.api.sendGuestSupport(text);
        _conv = await widget.api.guestConversation();
      }
      _draft.clear();
    } on PortalError catch (e) {
      _err = e.message;
    } catch (_) {
      _err = 'Could not send the message.';
    }
    if (mounted) setState(() => _busy = false);
  }

  Future<void> _openHistory(Json c) async {
    try {
      final d = await widget.api.portalSupportConversation('${c['id']}');
      if (mounted) setState(() { _conv = d; _list = false; });
    } on PortalError catch (e) {
      if (mounted) setState(() => _err = e.message);
    }
  }

  @override
  Widget build(BuildContext context) {
    final online = _desk?['online'] == true;
    final msgs = ((_conv?['messages'] as List?) ?? []).cast<Json>();
    return Scaffold(
      appBar: AppBar(
        title: const Text('Chat with Source Easy'),
        leading: _list || (_conv != null && widget.signedIn && _history.length > 1 && !_list)
            ? IconButton(
                icon: const Icon(Icons.arrow_back),
                onPressed: () {
                  if (_conv != null && !_list && widget.signedIn) {
                    setState(() { _conv = null; _list = _history.isNotEmpty; });
                  } else {
                    Navigator.pop(context);
                  }
                },
              )
            : null,
        actions: [
          if (widget.signedIn && _conv != null)
            TextButton(onPressed: () => setState(() { _conv = null; _list = false; _draft.text = widget.productTitle != null ? "I'd like to ask about ${widget.productTitle}" : ''; }), child: const Text('New')),
        ],
      ),
      body: Column(children: [
        Container(
          width: double.infinity,
          color: online ? Theme.of(context).colorScheme.primaryContainer : Theme.of(context).colorScheme.tertiaryContainer,
          padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 10),
          child: Row(children: [
            Container(width: 8, height: 8, decoration: BoxDecoration(color: online ? success : Theme.of(context).colorScheme.tertiary, shape: BoxShape.circle)),
            const SizedBox(width: 8),
            Expanded(child: Text(online ? 'Online · ${_desk?['message'] ?? 'We usually reply within 2 hours.'}' : (_desk?['message'] as String? ?? "We're away right now. Leave a message and we'll reply within 1 business day."),
                style: TextStyle(color: online ? Theme.of(context).colorScheme.onPrimaryContainer : Theme.of(context).colorScheme.onTertiaryContainer))),
          ]),
        ),
        if (widget.productTitle != null || _conv?['productTitle'] != null)
          Padding(padding: const EdgeInsets.fromLTRB(16, 8, 16, 0), child: Align(alignment: Alignment.centerLeft, child: Text('About: ${widget.productTitle ?? _conv?['productTitle']}', style: const TextStyle(fontWeight: FontWeight.w600)))),
        if (_err != null) Padding(padding: const EdgeInsets.all(12), child: Text(_err!, style: TextStyle(color: Theme.of(context).colorScheme.error))),
        if (_list) Expanded(child: ListView(children: [
          for (final c in _history)
            ListTile(
              leading: CircleAvatar(backgroundColor: brandContainer, foregroundColor: brandDark, child: Text('${c['productTitle'] ?? 'S'}'.characters.first.toUpperCase())),
              title: Text('${c['productTitle'] ?? 'Support chat'}', style: const TextStyle(fontWeight: FontWeight.w600)),
              subtitle: Text('${c['lastBody'] ?? ''}', maxLines: 1, overflow: TextOverflow.ellipsis),
              onTap: () => _openHistory(c),
            ),
        ]))
        else if (_conv != null) Expanded(child: ListView(padding: const EdgeInsets.symmetric(vertical: 12), children: [
          for (final m in msgs)
            ChatBubble(
              mine: m['authorKind'] == 'guest' || m['authorKind'] == 'customer',
              showTail: true,
              showAvatar: !(m['authorKind'] == 'guest' || m['authorKind'] == 'customer'),
              sender: (m['authorKind'] == 'guest' || m['authorKind'] == 'customer') ? null : (m['senderName'] as String? ?? 'Source Easy'),
              initials: m['senderName'] as String? ?? 'SE',
              child: Text('${m['content'] ?? ''}'),
            ),
          if (_conv?['convertedLeadRef'] != null) Padding(padding: const EdgeInsets.only(top: 8), child: Text('We opened sourcing request ${_conv!['convertedLeadRef']} for you.', textAlign: TextAlign.center, style: const TextStyle(fontSize: 12))),
        ]))
        else if (widget.signedIn) Expanded(child: Padding(padding: const EdgeInsets.all(16), child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
          Text('Message the Source Easy team. Your chat history stays with your account.', style: TextStyle(color: Theme.of(context).colorScheme.onSurfaceVariant)),
          const SizedBox(height: 16),
          TextField(controller: _draft, decoration: const InputDecoration(labelText: 'Message'), maxLines: 4),
          const SizedBox(height: 16),
          FilledButton(onPressed: _busy ? null : _start, child: Text(_busy ? 'Sending…' : 'Start chat')),
        ])))
        else Expanded(child: ListView(padding: const EdgeInsets.all(16), children: [
          Text('Tell us how to reach you and we’ll pick up the conversation here.', style: TextStyle(color: Theme.of(context).colorScheme.onSurfaceVariant)),
          const SizedBox(height: 16),
          TextField(controller: _name, decoration: const InputDecoration(labelText: 'Name')),
          const SizedBox(height: 12),
          TextField(controller: _phone, decoration: const InputDecoration(labelText: 'Phone'), keyboardType: TextInputType.phone),
          const SizedBox(height: 12),
          TextField(controller: _email, decoration: const InputDecoration(labelText: 'Email'), keyboardType: TextInputType.emailAddress),
          Padding(padding: const EdgeInsets.only(top: 6, bottom: 12), child: Text('Enter a phone number or email — one is enough.', style: TextStyle(fontSize: 12, color: Theme.of(context).colorScheme.onSurfaceVariant))),
          TextField(controller: _draft, decoration: const InputDecoration(labelText: 'Message'), maxLines: 3),
          CheckboxListTile(contentPadding: EdgeInsets.zero, value: _consent, onChanged: (v) => setState(() => _consent = v ?? false), title: const Text('I agree to be contacted about this conversation.')),
          FilledButton(onPressed: _busy ? null : _start, child: Text(_busy ? 'Starting…' : 'Start chat')),
        ])),
        if (_conv != null) ChatComposer(
          enabled: !_busy,
          onSend: _busy ? null : _send,
          input: TextField(controller: _draft, decoration: const InputDecoration(hintText: 'Write a message…', isDense: true, border: InputBorder.none, enabledBorder: InputBorder.none, focusedBorder: InputBorder.none, filled: false, contentPadding: EdgeInsets.symmetric(horizontal: 14, vertical: 10)), minLines: 1, maxLines: 4, onSubmitted: (_) => _send()),
        ),
      ]),
    );
  }
}
