import 'package:flutter/material.dart';

/// Pulsing placeholder used while a list is loading.
class SeSkeleton extends StatefulWidget {
  const SeSkeleton({super.key, this.width, this.height = 16, this.radius = 8});
  final double? width;
  final double height;
  final double radius;
  @override
  State<SeSkeleton> createState() => _SeSkeletonState();
}

class _SeSkeletonState extends State<SeSkeleton> with SingleTickerProviderStateMixin {
  late final AnimationController _c = AnimationController(vsync: this, duration: const Duration(milliseconds: 1100))..repeat(reverse: true);
  @override
  void dispose() { _c.dispose(); super.dispose(); }
  @override
  Widget build(BuildContext context) {
    final base = Theme.of(context).colorScheme.surfaceContainerHighest;
    return FadeTransition(
      opacity: Tween(begin: 0.45, end: 1.0).animate(CurvedAnimation(parent: _c, curve: Curves.easeInOut)),
      child: Container(
        width: widget.width,
        height: widget.height,
        decoration: BoxDecoration(color: base, borderRadius: BorderRadius.circular(widget.radius)),
      ),
    );
  }
}

class SeSkeletonList extends StatelessWidget {
  const SeSkeletonList({super.key, this.rows = 5});
  final int rows;
  @override
  Widget build(BuildContext context) => ListView(
        padding: const EdgeInsets.all(16),
        children: [
          for (var i = 0; i < rows; i++)
            const Padding(
              padding: EdgeInsets.only(bottom: 12),
              child: Row(children: [
                SeSkeleton(width: 48, height: 48, radius: 12),
                SizedBox(width: 12),
                Expanded(child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [SeSkeleton(height: 14), SizedBox(height: 8), SeSkeleton(width: 140, height: 12)])),
              ]),
            ),
        ],
      );
}

class SeEmpty extends StatelessWidget {
  const SeEmpty({super.key, required this.icon, required this.message, this.action, this.actionLabel});
  final IconData icon;
  final String message;
  final VoidCallback? action;
  final String? actionLabel;
  @override
  Widget build(BuildContext context) {
    final t = Theme.of(context);
    return Center(
      child: Padding(
        padding: const EdgeInsets.all(32),
        child: Column(mainAxisSize: MainAxisSize.min, children: [
          Icon(icon, size: 48, color: t.colorScheme.primary.withValues(alpha: 0.7)),
          const SizedBox(height: 12),
          Text(message, textAlign: TextAlign.center, style: t.textTheme.bodyLarge?.copyWith(color: t.colorScheme.onSurfaceVariant)),
          if (action != null && actionLabel != null) ...[
            const SizedBox(height: 16),
            FilledButton(onPressed: action, child: Text(actionLabel!)),
          ],
        ]),
      ),
    );
  }
}
