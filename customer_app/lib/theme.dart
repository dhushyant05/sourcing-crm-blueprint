import 'package:flutter/material.dart';

/// Shared Source Easy customer-app tokens. Matches the staff app and the
/// approved UI upgrade: logo blue, Inter, 12/16/20 radii, 48px buttons, slate neutrals.
const brand = Color(0xFF2A9FD6);
const brandDark = Color(0xFF1B7AAB);
const brandContainer = Color(0xFFE6F6FC);
const accent = Color(0xFFEA580C);
const success = Color(0xFF6CC04A);

ThemeData customerTheme(Brightness brightness) {
  final dark = brightness == Brightness.dark;
  final scheme = ColorScheme.fromSeed(
    seedColor: brand,
    brightness: brightness,
    primary: dark ? const Color(0xFF7DD3F0) : brand,
    surface: dark ? const Color(0xFF0F172A) : const Color(0xFFF8FAFC),
  );
  final card = dark ? const Color(0xFF111827) : Colors.white;
  final border = dark ? const Color(0xFF1F2937) : const Color(0xFFE2E8F0);
  final r12 = BorderRadius.circular(12);
  return ThemeData(
    useMaterial3: true,
    fontFamily: 'Inter',
    colorScheme: scheme,
    scaffoldBackgroundColor: scheme.surface,
    appBarTheme: AppBarTheme(
      backgroundColor: scheme.surface,
      surfaceTintColor: Colors.transparent,
      elevation: 0,
      scrolledUnderElevation: 0.5,
      centerTitle: false,
      titleTextStyle: TextStyle(fontFamily: 'Inter', fontSize: 18, fontWeight: FontWeight.w600, color: scheme.onSurface),
    ),
    cardTheme: CardThemeData(
      color: card,
      elevation: 0,
      surfaceTintColor: Colors.transparent,
      margin: const EdgeInsets.symmetric(horizontal: 12, vertical: 6),
      shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(16), side: BorderSide(color: border)),
    ),
    inputDecorationTheme: InputDecorationTheme(
      filled: true,
      fillColor: card,
      contentPadding: const EdgeInsets.symmetric(horizontal: 14, vertical: 14),
      border: OutlineInputBorder(borderRadius: r12, borderSide: BorderSide(color: border)),
      enabledBorder: OutlineInputBorder(borderRadius: r12, borderSide: BorderSide(color: border)),
      focusedBorder: OutlineInputBorder(borderRadius: r12, borderSide: BorderSide(color: scheme.primary, width: 1.6)),
    ),
    filledButtonTheme: FilledButtonThemeData(
      style: FilledButton.styleFrom(minimumSize: const Size(0, 48), shape: RoundedRectangleBorder(borderRadius: r12)),
    ),
    outlinedButtonTheme: OutlinedButtonThemeData(
      style: OutlinedButton.styleFrom(minimumSize: const Size(0, 48), shape: RoundedRectangleBorder(borderRadius: r12)),
    ),
    chipTheme: ChipThemeData(shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(999)), side: BorderSide(color: border)),
    floatingActionButtonTheme: FloatingActionButtonThemeData(
      backgroundColor: scheme.primary,
      foregroundColor: scheme.onPrimary,
      elevation: 2,
      shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(16)),
    ),
    navigationBarTheme: NavigationBarThemeData(
      backgroundColor: card,
      surfaceTintColor: Colors.transparent,
      elevation: 0,
      height: 68,
      indicatorColor: scheme.primary.withValues(alpha: 0.14),
      indicatorShape: RoundedRectangleBorder(borderRadius: r12),
      labelTextStyle: WidgetStatePropertyAll(TextStyle(fontFamily: 'Inter', fontSize: 11, fontWeight: FontWeight.w600, color: scheme.onSurfaceVariant, overflow: TextOverflow.ellipsis)),
    ),
    textTheme: const TextTheme(titleLarge: TextStyle(fontWeight: FontWeight.w700, letterSpacing: -0.2), titleMedium: TextStyle(fontWeight: FontWeight.w600)),
    listTileTheme: ListTileThemeData(shape: RoundedRectangleBorder(borderRadius: r12)),
    dividerTheme: DividerThemeData(color: border, space: 1),
    snackBarTheme: SnackBarThemeData(behavior: SnackBarBehavior.floating, shape: RoundedRectangleBorder(borderRadius: r12)),
  );
}

/// Pulsing placeholder used while a list or grid is loading.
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
            Padding(
              padding: const EdgeInsets.only(bottom: 12),
              child: Row(children: [
                const SeSkeleton(width: 48, height: 48, radius: 12),
                const SizedBox(width: 12),
                const Expanded(child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [SeSkeleton(height: 14), SizedBox(height: 8), SeSkeleton(width: 140, height: 12)])),
              ]),
            ),
        ],
      );
}

/// Friendly empty state with an icon, a short message and an optional action.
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
