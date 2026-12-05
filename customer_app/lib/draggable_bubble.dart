import 'package:flutter/material.dart';
import 'notifications.dart';

/// Floating, draggable chat bubble. Drag it anywhere inside its parent [Stack]; on release it snaps to the nearest side
/// edge, never covers the bottom navigation / FABs ([bottomReserve]) or the safe areas, and remembers where it was
/// ([initial] / [onMoved], stored by the caller). A tap opens the chat. Shows an unread [badge].
class DraggableChatBubble extends StatefulWidget {
  const DraggableChatBubble({super.key, required this.onTap, this.badge = 0, this.initial, this.onMoved, this.bottomReserve = 16, this.tooltip = 'Chat', this.icon = Icons.chat_bubble_outline});
  final VoidCallback onTap;
  final int badge;
  /// Saved position: side (true = right) and vertical fraction 0 (top) … 1 (bottom) of the free area.
  final ({bool right, double y})? initial;
  final void Function(bool right, double y)? onMoved;
  /// Space kept free at the bottom (bottom nav is outside the body already; this keeps clear of FABs).
  final double bottomReserve;
  final String tooltip;
  final IconData icon;
  static const size = 56.0, edge = 12.0, topReserve = 8.0;
  @override
  State<DraggableChatBubble> createState() => _DraggableChatBubbleState();
}

class _DraggableChatBubbleState extends State<DraggableChatBubble> {
  late bool _right = widget.initial?.right ?? true;
  late double _y = (widget.initial?.y ?? 1).clamp(0.0, 1.0);
  Offset? _drag; // while dragging: top-left in the parent's coordinates
  bool _moved = false;

  @override
  void didUpdateWidget(DraggableChatBubble old) {
    super.didUpdateWidget(old);
    if (old.initial == null && widget.initial != null && _drag == null) { _right = widget.initial!.right; _y = widget.initial!.y.clamp(0.0, 1.0); }
  }

  @override
  Widget build(BuildContext context) {
    return LayoutBuilder(builder: (context, c) {
      final pad = MediaQuery.paddingOf(context);
      const s = DraggableChatBubble.size, e = DraggableChatBubble.edge;
      final minTop = DraggableChatBubble.topReserve, maxTop = (c.maxHeight - s - widget.bottomReserve - pad.bottom).clamp(minTop, double.infinity);
      final left = _drag?.dx ?? (_right ? c.maxWidth - s - e - pad.right : e + pad.left);
      final top = _drag?.dy ?? (minTop + (maxTop - minTop) * _y);
      final scheme = Theme.of(context).colorScheme;
      return Stack(children: [
        AnimatedPositioned(
          duration: _drag == null ? const Duration(milliseconds: 220) : Duration.zero,
          curve: Curves.easeOutCubic,
          left: left, top: top,
          child: GestureDetector(
            key: const Key('chat-bubble'),
            onPanStart: (d) => setState(() { _moved = false; _drag = Offset(left, top); }),
            onPanUpdate: (d) => setState(() {
              _moved = true;
              final p = (_drag ?? Offset(left, top)) + d.delta;
              _drag = Offset(p.dx.clamp(0.0, c.maxWidth - s), p.dy.clamp(0.0, c.maxHeight - s));
            }),
            onPanEnd: (_) {
              final p = _drag ?? Offset(left, top);
              final right = p.dx + s / 2 > c.maxWidth / 2;
              final y = maxTop <= minTop ? 1.0 : ((p.dy - minTop) / (maxTop - minTop)).clamp(0.0, 1.0);
              setState(() { _right = right; _y = y; _drag = null; });
              if (_moved) widget.onMoved?.call(right, y);
            },
            child: Tooltip(message: widget.tooltip, child: Semantics(button: true, label: widget.tooltip, child: Material(
              color: scheme.primary, elevation: _drag != null ? 10 : 6, shape: const CircleBorder(), shadowColor: Colors.black54,
              child: InkWell(customBorder: const CircleBorder(), onTap: widget.onTap, child: SizedBox(width: s, height: s, child: Stack(clipBehavior: Clip.none, alignment: Alignment.center, children: [
                Icon(widget.icon, color: scheme.onPrimary),
                if (widget.badge > 0) Positioned(right: -2, top: -2, child: TweenAnimationBuilder<double>(
                  key: ValueKey(widget.badge),
                  tween: Tween(begin: 1.2, end: 1), duration: const Duration(milliseconds: 450), curve: Curves.easeOut,
                  builder: (_, v, child) => Transform.scale(scale: v, child: child),
                  child: Container(
                    key: const Key('chat-bubble-badge'),
                    padding: const EdgeInsets.symmetric(horizontal: 5, vertical: 1), constraints: const BoxConstraints(minWidth: 20),
                    decoration: BoxDecoration(color: const Color(0xFFE11D48), borderRadius: BorderRadius.circular(10), border: Border.all(color: scheme.surface, width: 1.5)),
                    child: Text(badgeLabel(widget.badge), textAlign: TextAlign.center, style: const TextStyle(color: Colors.white, fontSize: 11, fontWeight: FontWeight.w700))))),
              ]))),
            ))),
          ),
        ),
      ]);
    });
  }
}
