import 'package:flutter/material.dart';

/// Shared Source Easy chat chrome: grouped bubbles with a soft tail, avatars,
/// date separators and a rounded composer. Feature logic stays in the screens.
class ChatDateSep extends StatelessWidget {
  const ChatDateSep(this.label, {super.key});
  final String label;
  @override
  Widget build(BuildContext context) {
    final t = Theme.of(context);
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 10),
      child: Row(children: [
        const Expanded(child: Divider()),
        Padding(padding: const EdgeInsets.symmetric(horizontal: 10), child: Text(label, style: t.textTheme.labelSmall?.copyWith(color: t.colorScheme.onSurfaceVariant))),
        const Expanded(child: Divider()),
      ]),
    );
  }
}

class ChatBubble extends StatelessWidget {
  const ChatBubble({
    super.key,
    required this.mine,
    required this.child,
    this.sender,
    this.time,
    this.status,
    this.system = false,
    this.note = false,
    this.showTail = true,
    this.showAvatar = true,
    this.initials,
  });
  final bool mine, system, note, showTail, showAvatar;
  final Widget child;
  final String? sender, time, initials;
  final Widget? status;

  @override
  Widget build(BuildContext context) {
    final t = Theme.of(context);
    final cs = t.colorScheme;
    if (system) {
      return Padding(
        padding: const EdgeInsets.symmetric(vertical: 8, horizontal: 24),
        child: Text(sender ?? '', textAlign: TextAlign.center, style: t.textTheme.labelSmall?.copyWith(color: cs.onSurfaceVariant)),
      );
    }
    final radius = BorderRadius.only(
      topLeft: const Radius.circular(18),
      topRight: const Radius.circular(18),
      bottomLeft: Radius.circular(mine ? 18 : (showTail ? 4 : 18)),
      bottomRight: Radius.circular(mine ? (showTail ? 4 : 18) : 18),
    );
    final Color bg;
    final Color fg;
    if (note) {
      bg = cs.tertiaryContainer;
      fg = cs.onTertiaryContainer;
    } else if (mine) {
      bg = cs.primary;
      fg = cs.onPrimary;
    } else {
      bg = cs.surfaceContainerHighest;
      fg = cs.onSurface;
    }
    final bubble = ConstrainedBox(
      constraints: BoxConstraints(maxWidth: MediaQuery.sizeOf(context).width * 0.78),
      child: Container(
        margin: EdgeInsets.only(top: showAvatar ? 6 : 2, bottom: showTail ? 6 : 1),
        padding: const EdgeInsets.fromLTRB(12, 8, 12, 8),
        decoration: BoxDecoration(color: bg, borderRadius: radius),
        child: DefaultTextStyle(
          style: t.textTheme.bodyMedium!.copyWith(color: fg),
          child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
            if (sender != null && sender!.isNotEmpty && (!mine || note))
              Padding(padding: const EdgeInsets.only(bottom: 2), child: Text(sender!, style: TextStyle(fontWeight: FontWeight.w600, fontSize: 11, color: fg.withValues(alpha: 0.85)))),
            child,
            if (time != null || status != null)
              Padding(
                padding: const EdgeInsets.only(top: 4),
                child: Row(mainAxisSize: MainAxisSize.min, children: [
                  if (time != null) Text(time!, style: TextStyle(fontSize: 10, color: fg.withValues(alpha: 0.7))),
                  if (status != null) ...[const SizedBox(width: 4), status!],
                ]),
              ),
          ]),
        ),
      ),
    );
    final avatar = showAvatar && !mine
        ? CircleAvatar(
            radius: 14,
            backgroundColor: cs.primaryContainer,
            foregroundColor: cs.onPrimaryContainer,
            child: Text((initials ?? (sender ?? '?')).characters.first.toUpperCase(), style: const TextStyle(fontSize: 12, fontWeight: FontWeight.w700)),
          )
        : const SizedBox(width: 28);
    return Padding(
      padding: const EdgeInsets.symmetric(horizontal: 8),
      child: Row(
        mainAxisAlignment: mine ? MainAxisAlignment.end : MainAxisAlignment.start,
        crossAxisAlignment: CrossAxisAlignment.end,
        children: [
          if (!mine) ...[avatar, const SizedBox(width: 6)],
          Flexible(child: bubble),
          if (mine) const SizedBox(width: 8),
        ],
      ),
    );
  }
}

class ChatComposer extends StatelessWidget {
  const ChatComposer({super.key, required this.input, this.leading = const [], this.onSend, this.enabled = true, this.send});
  final Widget input;
  final List<Widget> leading;
  final VoidCallback? onSend;
  final bool enabled;
  final Widget? send;
  @override
  Widget build(BuildContext context) {
    final cs = Theme.of(context).colorScheme;
    return Material(
      color: Theme.of(context).colorScheme.surface,
      child: SafeArea(
        top: false,
        child: Padding(
          padding: const EdgeInsets.fromLTRB(8, 6, 8, 8),
          child: Row(crossAxisAlignment: CrossAxisAlignment.end, children: [
            ...leading,
            Expanded(
              child: DecoratedBox(
                decoration: BoxDecoration(
                  color: cs.surfaceContainerHighest,
                  borderRadius: BorderRadius.circular(24),
                ),
                child: input,
              ),
            ),
            const SizedBox(width: 6),
            send ?? IconButton.filled(onPressed: enabled ? onSend : null, icon: const Icon(Icons.send, size: 18), style: IconButton.styleFrom(minimumSize: const Size(44, 44))),
          ]),
        ),
      ),
    );
  }
}
