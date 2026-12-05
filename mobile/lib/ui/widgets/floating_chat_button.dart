import 'dart:async';
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:path_provider/path_provider.dart';
import 'package:provider/provider.dart';

import '../../l10n/l10n.dart';
import '../../services/session.dart';
import '../screens/chat_list_screen.dart';
import 'draggable_bubble.dart';

/// Floating, draggable chat bubble for staff main screens (put it in a [Positioned.fill] over the body). Drag it
/// anywhere; it snaps to the nearest side, keeps clear of screen FABs and remembers its spot. Opens the inbox as a sheet.
class FloatingChatButton extends StatefulWidget {
  const FloatingChatButton({super.key});
  @override
  State<FloatingChatButton> createState() => _FloatingChatButtonState();
}

class _FloatingChatButtonState extends State<FloatingChatButton> {
  int _unread = 0;
  Timer? _poll;
  ({bool right, double y})? _at;

  static Future<File> _posFile() async => File('${(await getApplicationSupportDirectory()).path}/chat_bubble_pos_v1.txt');

  Future<void> _loadPos() async {
    try {
      final f = await _posFile();
      if (!await f.exists()) return;
      final p = (await f.readAsString()).split(',');
      if (p.length == 2 && mounted) setState(() => _at = (right: p[0] == 'r', y: double.tryParse(p[1]) ?? 1));
    } catch (_) {}
  }

  Future<void> _savePos(bool right, double y) async {
    _at = (right: right, y: y);
    try { await (await _posFile()).writeAsString('${right ? 'r' : 'l'},${y.toStringAsFixed(3)}'); } catch (_) {}
  }

  @override
  void initState() {
    super.initState();
    unawaited(_loadPos());
    WidgetsBinding.instance.addPostFrameCallback((_) => _refresh());
    _poll = Timer.periodic(const Duration(seconds: 20), (_) => _refresh());
  }

  Future<void> _refresh() async {
    if (!mounted) return;
    final s = context.read<Session>();
    if (!s.perms.canChat) return;
    try {
      final boxes = await s.repo.chatInboxes();
      final personal = boxes.cast<Map<String, dynamic>?>().firstWhere(
            (i) => i?['kind'] == 'PERSONAL',
            orElse: () => boxes.isNotEmpty ? boxes.first : null,
          );
      var n = (personal?['unread'] as num?)?.toInt() ?? 0;
      // Team inboxes too (Customer support: website, portal and Fortune Engineering chats waiting for a reply).
      for (final b in boxes.where((b) => b['kind'] == 'TEAM')) {
        n += (b['unread'] as num?)?.toInt() ?? 0;
      }
      try {
        final internal = await s.repo.internalChat();
        for (final key in const ['channels', 'dms']) {
          for (final row in ((internal[key] as List?) ?? const []).whereType<Map>()) {
            n += (row['unread'] as num?)?.toInt() ?? 0;
          }
        }
      } catch (_) {}
      if (mounted) setState(() => _unread = n);
    } catch (_) {}
  }

  @override
  void dispose() {
    _poll?.cancel();
    super.dispose();
  }

  void _open() {
    showModalBottomSheet<void>(
      context: context,
      isScrollControlled: true,
      useSafeArea: true,
      builder: (c) => SizedBox(
        height: MediaQuery.of(c).size.height * 0.92,
        child: const ChatListScreen(),
      ),
    ).whenComplete(_refresh);
  }

  @override
  Widget build(BuildContext context) {
    if (!context.watch<Session>().perms.canChat) return const SizedBox.shrink();
    final l = context.l10n;
    return DraggableChatBubble(
      key: const Key('staff-chat-bubble'),
      tooltip: l.openChat,
      onTap: _open,
      badge: _unread,
      initial: _at,
      bottomReserve: 88, // screens' own "add" buttons sit bottom-right
      onMoved: (r, y) => unawaited(_savePos(r, y)),
    );
  }
}
