import 'package:flutter/material.dart';

import '../../l10n/l10n.dart';
import '../../services/presence.dart';

/// Available/Away switch for eligible support staff. Hidden when [Presence.state.counts] is false
/// (China, suppliers, or anyone without Customer support access).
class PresenceToggle extends StatelessWidget {
  const PresenceToggle({super.key, required this.presence});
  final Presence presence;

  @override
  Widget build(BuildContext context) {
    return ListenableBuilder(
      listenable: presence,
      builder: (context, _) {
        final st = presence.state;
        if (st == null || !st.counts) return const SizedBox.shrink();
        final l = context.l10n;
        final away = st.isAway;
        return PopupMenuButton<Object>(
          key: const Key('presence-toggle'),
          tooltip: away ? l.presenceAway : l.presenceAvailable,
          offset: const Offset(0, 40),
          onSelected: (v) {
            if (v is String) {
              unawaitedSet(v);
            } else if (v is int) {
              presence.setIdleMinutes(v);
            }
          },
          itemBuilder: (c) => [
            CheckedPopupMenuItem<String>(
              key: const Key('presence-available'),
              value: 'available',
              checked: !away,
              child: Row(children: [
                const _Dot(Color(0xFF22C55E)),
                const SizedBox(width: 8),
                Text(l.presenceAvailable),
              ]),
            ),
            CheckedPopupMenuItem<String>(
              key: const Key('presence-away'),
              value: 'away',
              checked: away,
              child: Row(children: [
                const _Dot(Color(0xFF9CA3AF)),
                const SizedBox(width: 8),
                Text(l.presenceAway),
              ]),
            ),
            const PopupMenuDivider(),
            PopupMenuItem<Object>(
              enabled: false,
              child: Text(l.presenceAutoAway, style: Theme.of(c).textTheme.labelMedium),
            ),
            for (final m in Presence.idleChoices)
              CheckedPopupMenuItem<int>(
                key: Key('presence-idle-$m'),
                value: m,
                checked: presence.idleMinutes == m,
                child: Text(m == 0 ? l.presenceAutoAwayOff : l.presenceAutoAwayMin(m)),
              ),
            PopupMenuItem<Object>(
              enabled: false,
              child: SizedBox(
                width: 240,
                child: Text(l.presenceHint, style: Theme.of(c).textTheme.bodySmall),
              ),
            ),
          ],
          child: Padding(
            padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 4),
            child: Row(mainAxisSize: MainAxisSize.min, children: [
              _Dot(away ? const Color(0xFF9CA3AF) : const Color(0xFF22C55E)),
              const SizedBox(width: 6),
              Text(away ? l.presenceAway : l.presenceAvailable, style: Theme.of(context).textTheme.labelLarge),
              const Icon(Icons.arrow_drop_down, size: 20),
            ]),
          ),
        );
      },
    );
  }

  void unawaitedSet(String status) {
    presence.setStatus(status);
  }
}

class _Dot extends StatelessWidget {
  const _Dot(this.color);
  final Color color;
  @override
  Widget build(BuildContext context) => Container(
        width: 8,
        height: 8,
        decoration: BoxDecoration(color: color, shape: BoxShape.circle),
      );
}
