import 'dart:async';

import 'package:flutter/material.dart';
import 'package:intl/intl.dart';
import 'package:video_player/video_player.dart';

import 'api.dart';

/// Trending videos ("reels"): a sideways strip of 9:16 cards on the catalog tab and a full-screen vertical viewer.
/// Only public product-card fields come from the server (title, slug, public price, MOQ, cover).
class Reel {
  Reel(this.json);
  final Json json;
  String get id => '${json['id']}';
  String get title => '${json['title'] ?? ''}';
  String get videoUrl => '${json['videoUrl'] ?? ''}';
  String? get posterUrl => json['posterUrl'] == null ? null : '${json['posterUrl']}';
  Json get product => (json['product'] as Json?) ?? const {};
  String get slug => '${product['slug'] ?? ''}';
  String get productTitle => '${product['title'] ?? ''}';
  String? get productImage {
    final im = product['image'] as Json?;
    final u = im?['cardUrl'] ?? im?['url'];
    return u == null ? null : '$u';
  }

  /// INR price text only when the product page already shows one publicly (never "Get quote" on a reel).
  String? get price {
    String? fmt(Object? p) {
      final a = ((p as Json?)?['amounts'] as Json?)?['INR'] as Json?;
      final min = a?['min'], max = a?['max'];
      if (min is! num) return null;
      final f = NumberFormat.currency(locale: 'en_IN', symbol: '₹', decimalDigits: 0);
      return (max is num && max != min) ? '${f.format(min)} – ${f.format(max)}' : f.format(min);
    }
    if (product['clearance'] == true && product['clearancePrice'] is Map) { final c = fmt(product['clearancePrice']); if (c != null) return c; }
    return fmt(product['price']);
  }

  String? get moq => product['moq'] == null ? null : 'MOQ ${product['moq']} ${product['unit'] ?? 'pcs'}';
}

String absUrl(PortalApi api, String url) => url.startsWith('http') ? url : api.base.resolve(url).toString();

/// Live reels from a public product payload (`videos` on the product page API).
List<Reel> reelsOnProduct(Json p) {
  final videos = ((p['videos'] as List?) ?? []).whereType<Json>();
  final images = ((p['images'] as List?) ?? []).whereType<Json>();
  Json? cover;
  for (final im in images) {
    if (im['cover'] == true) { cover = im; break; }
  }
  cover ??= images.isEmpty ? null : images.first;
  final product = <String, dynamic>{
    'id': p['id'],
    'slug': p['slug'],
    'title': p['title'],
    'price': p['price'],
    'moq': p['moq'],
    'unit': p['unit'],
    'clearance': p['clearance'],
    'clearancePrice': p['clearancePrice'],
    'clearanceDiscountPct': p['clearanceDiscountPct'],
    'isSample': p['isSample'],
    'image': cover == null ? null : {'id': cover['id'], 'url': cover['url'], 'cardUrl': cover['cardUrl']},
  };
  return [
    for (final v in videos)
      Reel({
        'id': v['id'],
        'title': v['title'] ?? p['title'],
        'videoUrl': v['videoUrl'],
        'posterUrl': v['posterUrl'],
        'durationSec': v['durationSec'],
        'mime': v['mime'],
        'product': product,
      }),
  ];
}


const _ringColors = [Color(0xFFF97316), Color(0xFFEC4899), Color(0xFF8B5CF6), Color(0xFFF59E0B), Color(0xFFF97316)];

class _Header extends StatelessWidget {
  const _Header({this.onSeeAll});
  final VoidCallback? onSeeAll;
  @override
  Widget build(BuildContext context) {
    return Row(children: [
      Container(
        width: 40, height: 40, padding: const EdgeInsets.all(2),
        decoration: const BoxDecoration(shape: BoxShape.circle, gradient: SweepGradient(colors: _ringColors)),
        child: Container(decoration: const BoxDecoration(shape: BoxShape.circle, color: Colors.white),
          child: const Icon(Icons.local_fire_department_rounded, color: Color(0xFFF97316), size: 22)),
      ),
      const SizedBox(width: 10),
      const Expanded(child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
        Text('Trending', style: TextStyle(fontSize: 18, fontWeight: FontWeight.w800, letterSpacing: -0.2)),
        Text('Short videos from the catalog', style: TextStyle(fontSize: 12, color: Color(0xFF64748B))),
      ])),
      if (onSeeAll != null) TextButton(onPressed: onSeeAll, child: const Text('See all', style: TextStyle(fontWeight: FontWeight.w700))),
    ]);
  }
}

/// Horizontal reels strip. Hidden when there are no reels; shimmer skeletons while loading.
class ReelsStrip extends StatefulWidget {
  const ReelsStrip({super.key, required this.api, required this.openProduct});
  final PortalApi api;
  final void Function(BuildContext context, String slug) openProduct;
  @override
  State<ReelsStrip> createState() => _ReelsStripState();
}

class _ReelsStripState extends State<ReelsStrip> {
  List<Reel>? _reels;
  int _active = 0;
  bool _viewerOpen = false;
  PageController? _pc;

  @override
  void initState() { super.initState(); _load(); }
  @override
  void dispose() { _pc?.dispose(); super.dispose(); }

  Future<void> _load() async {
    try {
      final list = await widget.api.trendingVideos();
      if (mounted) setState(() => _reels = list.map(Reel.new).toList());
    } catch (_) {
      if (mounted) setState(() => _reels = const []);
    }
  }

  Future<void> _open(int i) async {
    setState(() => _viewerOpen = true);
    await openReelsViewer(context, widget.api, _reels!, i, widget.openProduct);
    if (mounted) setState(() => _viewerOpen = false);
  }

  @override
  Widget build(BuildContext context) {
    final reels = _reels;
    if (reels != null && reels.isEmpty) return const SizedBox.shrink();
    final reduced = MediaQuery.of(context).disableAnimations;
    return LayoutBuilder(builder: (context, c) {
      final cardW = (c.maxWidth * 0.42).clamp(130.0, 210.0);
      final cardH = cardW * 16 / 9;
      _pc ??= PageController(viewportFraction: (cardW + 12) / c.maxWidth);
      return Padding(
        padding: const EdgeInsets.only(top: 12),
        child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          _Header(onSeeAll: reels == null ? null : () => Navigator.push(context, MaterialPageRoute<void>(builder: (_) => ReelsGridScreen(api: widget.api, reels: reels, openProduct: widget.openProduct)))),
          const SizedBox(height: 12),
          SizedBox(
            height: cardH,
            child: reels == null
                ? ListView.separated(
                    scrollDirection: Axis.horizontal, physics: const NeverScrollableScrollPhysics(), itemCount: 4,
                    separatorBuilder: (_, _) => const SizedBox(width: 12),
                    itemBuilder: (_, _) => _Skeleton(width: cardW, height: cardH, animate: !reduced))
                : PageView.builder(
                    controller: _pc, padEnds: false, itemCount: reels.length,
                    physics: const BouncingScrollPhysics(parent: PageScrollPhysics()),
                    onPageChanged: (i) => setState(() => _active = i),
                    itemBuilder: (context, i) => Padding(
                      padding: const EdgeInsets.only(right: 12),
                      child: ReelCard(
                        key: ValueKey(reels[i].id), api: widget.api, reel: reels[i],
                        active: i == _active && !_viewerOpen && !reduced,
                        onTap: () => _open(i),
                        onViewProduct: () => widget.openProduct(context, reels[i].slug),
                      ),
                    ),
                  ),
          ),
        ]),
      );
    });
  }
}

class _Skeleton extends StatefulWidget {
  const _Skeleton({required this.width, required this.height, required this.animate});
  final double width, height;
  final bool animate;
  @override
  State<_Skeleton> createState() => _SkeletonState();
}

class _SkeletonState extends State<_Skeleton> with SingleTickerProviderStateMixin {
  late final AnimationController _c = AnimationController(vsync: this, duration: const Duration(milliseconds: 1400));
  @override
  void initState() { super.initState(); if (widget.animate) _c.repeat(); }
  @override
  void dispose() { _c.dispose(); super.dispose(); }
  @override
  Widget build(BuildContext context) {
    return ClipRRect(
      borderRadius: BorderRadius.circular(18),
      child: AnimatedBuilder(animation: _c, builder: (_, _) {
        final t = _c.value * 3 - 1;
        return Container(width: widget.width, height: widget.height,
          decoration: BoxDecoration(gradient: LinearGradient(begin: Alignment(t - 1, 0), end: Alignment(t + 1, 0),
            colors: const [Color(0xFFF1F5F9), Color(0xFFE2E8F0), Color(0xFFF1F5F9)])));
      }),
    );
  }
}

/// One 9:16 card. The video controller only exists while the card is the active one (muted, looping).
class ReelCard extends StatefulWidget {
  const ReelCard({super.key, required this.api, required this.reel, required this.active, required this.onTap, required this.onViewProduct, this.showProductLink = true});
  final PortalApi api;
  final Reel reel;
  final bool active;
  final bool showProductLink;
  final VoidCallback onTap, onViewProduct;
  @override
  State<ReelCard> createState() => _ReelCardState();
}

class _ReelCardState extends State<ReelCard> {
  VideoPlayerController? _v;
  bool _ready = false;

  @override
  void initState() { super.initState(); if (widget.active) _start(); }
  @override
  void didUpdateWidget(ReelCard old) {
    super.didUpdateWidget(old);
    if (widget.active && !old.active) _start();
    if (!widget.active && old.active) _stop();
  }
  @override
  void dispose() { _v?.dispose(); super.dispose(); }

  Future<void> _start() async {
    final v = VideoPlayerController.networkUrl(Uri.parse(absUrl(widget.api, widget.reel.videoUrl)), videoPlayerOptions: VideoPlayerOptions(mixWithOthers: true));
    _v = v;
    try {
      await v.initialize();
      if (!mounted || _v != v) { await v.dispose(); return; }
      await v.setVolume(0); await v.setLooping(true); await v.play();
      setState(() => _ready = true);
    } catch (_) { /* poster stays */ }
  }

  void _stop() { final v = _v; _v = null; setState(() => _ready = false); v?.dispose(); }

  @override
  Widget build(BuildContext context) {
    final r = widget.reel;
    final poster = r.posterUrl ?? r.productImage;
    final v = _v;
    return GestureDetector(
      onTap: widget.onTap,
      child: ClipRRect(
        borderRadius: BorderRadius.circular(18),
        child: Stack(fit: StackFit.expand, children: [
          const ColoredBox(color: Color(0xFF0F172A)),
          if (poster != null) Image.network(absUrl(widget.api, poster), fit: BoxFit.cover, errorBuilder: (_, _, _) => const SizedBox.shrink()),
          if (v != null && _ready) FittedBox(fit: BoxFit.cover, clipBehavior: Clip.hardEdge,
            child: SizedBox(width: v.value.size.width, height: v.value.size.height, child: VideoPlayer(v))),
          const DecoratedBox(decoration: BoxDecoration(gradient: LinearGradient(begin: Alignment.topCenter, end: Alignment.bottomCenter,
            stops: [0, 0.25, 0.45, 1], colors: [Color(0x55000000), Color(0x00000000), Color(0x00000000), Color(0xD9000000)]))),
          if (v != null && _ready) Positioned(left: 12, right: 12, top: 10, child: ClipRRect(borderRadius: BorderRadius.circular(2),
            child: SizedBox(height: 3, child: VideoProgressIndicator(v, allowScrubbing: false, padding: EdgeInsets.zero,
              colors: const VideoProgressColors(playedColor: Colors.white, bufferedColor: Color(0x55FFFFFF), backgroundColor: Color(0x33FFFFFF)))))),
          if (!widget.active) Positioned(right: 10, top: 10, child: Container(width: 28, height: 28,
            decoration: const BoxDecoration(color: Color(0x59000000), shape: BoxShape.circle),
            child: const Icon(Icons.play_arrow_rounded, color: Colors.white, size: 18))),
          Positioned(left: 12, right: 12, bottom: 12, child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
            Text(r.productTitle, maxLines: 2, overflow: TextOverflow.ellipsis,
              style: const TextStyle(color: Colors.white, fontWeight: FontWeight.w700, fontSize: 13, height: 1.25, shadows: [Shadow(blurRadius: 6, color: Colors.black54)])),
            if (r.price != null) Padding(padding: const EdgeInsets.only(top: 2),
              child: Text(r.price!, style: const TextStyle(color: Colors.white, fontWeight: FontWeight.w800, fontSize: 13))),
            if (widget.showProductLink) ...[
              const SizedBox(height: 8),
              GestureDetector(
                onTap: widget.onViewProduct,
                child: Container(padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 5),
                  decoration: BoxDecoration(color: Colors.white.withValues(alpha: 0.95), borderRadius: BorderRadius.circular(99)),
                  child: const Row(mainAxisSize: MainAxisSize.min, children: [
                    Icon(Icons.shopping_bag_outlined, size: 13, color: Color(0xFF0F172A)), SizedBox(width: 4),
                    Text('View product', style: TextStyle(fontSize: 11, fontWeight: FontWeight.w700, color: Color(0xFF0F172A))),
                  ])),
              ),
            ],
          ])),
        ]),
      ),
    );
  }
}

/// "See all": every reel in a 2-column grid.
class ReelsGridScreen extends StatelessWidget {
  const ReelsGridScreen({super.key, required this.api, required this.reels, required this.openProduct});
  final PortalApi api;
  final List<Reel> reels;
  final void Function(BuildContext context, String slug) openProduct;
  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(title: const Text('Trending videos')),
      body: GridView.builder(
        padding: const EdgeInsets.all(16), itemCount: reels.length,
        gridDelegate: const SliverGridDelegateWithFixedCrossAxisCount(crossAxisCount: 2, childAspectRatio: 9 / 16, crossAxisSpacing: 12, mainAxisSpacing: 12),
        itemBuilder: (context, i) => ReelCard(api: api, reel: reels[i], active: false,
          onTap: () => openReelsViewer(context, api, reels, i, openProduct),
          onViewProduct: () => openProduct(context, reels[i].slug)),
      ),
    );
  }
}

Future<void> openReelsViewer(BuildContext context, PortalApi api, List<Reel> reels, int start, void Function(BuildContext, String) openProduct) async {
  final slug = await Navigator.of(context).push<String>(PageRouteBuilder<String>(
    opaque: true, barrierColor: Colors.black,
    transitionDuration: MediaQuery.of(context).disableAnimations ? Duration.zero : const Duration(milliseconds: 220),
    pageBuilder: (_, _, _) => ReelsViewer(api: api, reels: reels, start: start),
    transitionsBuilder: (_, a, _, child) => FadeTransition(opacity: a, child: child),
  ));
  if (slug != null && slug.isNotEmpty && context.mounted) openProduct(context, slug);
}

/// Full-screen vertical viewer: swipe up/down, tap to mute/unmute, "Shop now" to the product page, close X.
class ReelsViewer extends StatefulWidget {
  const ReelsViewer({super.key, required this.api, required this.reels, required this.start});
  final PortalApi api;
  final List<Reel> reels;
  final int start;
  @override
  State<ReelsViewer> createState() => _ReelsViewerState();
}

class _ReelsViewerState extends State<ReelsViewer> {
  late final PageController _pc = PageController(initialPage: widget.start);
  late int _idx = widget.start;
  bool _muted = true;
  int _pulse = 0;

  @override
  void dispose() { _pc.dispose(); super.dispose(); }

  @override
  Widget build(BuildContext context) {
    final n = widget.reels.length;
    return Scaffold(
      backgroundColor: Colors.black,
      body: Stack(children: [
        PageView.builder(
          controller: _pc, scrollDirection: Axis.vertical, itemCount: n,
          onPageChanged: (i) => setState(() => _idx = i),
          itemBuilder: (context, i) => _ViewerPage(
            key: ValueKey(widget.reels[i].id), api: widget.api, reel: widget.reels[i],
            active: i == _idx, preload: (i - _idx).abs() <= 1, muted: _muted, pulse: i == _idx ? _pulse : 0,
            onTap: () => setState(() { _muted = !_muted; _pulse++; }),
            onShop: () => Navigator.of(context).pop(widget.reels[i].slug),
          ),
        ),
        SafeArea(child: Padding(padding: const EdgeInsets.fromLTRB(12, 8, 8, 0), child: Row(children: [
          Container(padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 6), decoration: BoxDecoration(color: Colors.black38, borderRadius: BorderRadius.circular(99)),
            child: Row(mainAxisSize: MainAxisSize.min, children: [
              const Icon(Icons.local_fire_department_rounded, color: Color(0xFFFB923C), size: 18), const SizedBox(width: 4),
              const Text('Trending', style: TextStyle(color: Colors.white, fontWeight: FontWeight.w700)), const SizedBox(width: 6),
              Text('${_idx + 1}/$n', style: const TextStyle(color: Colors.white70, fontSize: 12)),
            ])),
          const Spacer(),
          IconButton(onPressed: () => setState(() { _muted = !_muted; _pulse++; }), tooltip: _muted ? 'Unmute' : 'Mute',
            style: IconButton.styleFrom(backgroundColor: Colors.black38), icon: Icon(_muted ? Icons.volume_off_rounded : Icons.volume_up_rounded, color: Colors.white)),
          const SizedBox(width: 4),
          IconButton(onPressed: () => Navigator.of(context).pop(), tooltip: 'Close',
            style: IconButton.styleFrom(backgroundColor: Colors.black38), icon: const Icon(Icons.close_rounded, color: Colors.white, size: 26)),
        ]))),
      ]),
    );
  }
}

class _ViewerPage extends StatefulWidget {
  const _ViewerPage({super.key, required this.api, required this.reel, required this.active, required this.preload, required this.muted, required this.pulse, required this.onTap, required this.onShop});
  final PortalApi api;
  final Reel reel;
  final bool active, preload, muted;
  final int pulse;
  final VoidCallback onTap, onShop;
  @override
  State<_ViewerPage> createState() => _ViewerPageState();
}

class _ViewerPageState extends State<_ViewerPage> {
  VideoPlayerController? _v;
  bool _ready = false, _showIcon = false;
  Timer? _iconTimer;

  @override
  void initState() { super.initState(); if (widget.preload) _init(); }
  @override
  void didUpdateWidget(_ViewerPage old) {
    super.didUpdateWidget(old);
    if (widget.preload && _v == null) _init();
    if (!widget.preload && _v != null) { _v!.dispose(); _v = null; _ready = false; }
    _sync();
    if (widget.pulse != old.pulse && widget.active) {
      setState(() => _showIcon = true);
      _iconTimer?.cancel(); _iconTimer = Timer(const Duration(milliseconds: 800), () { if (mounted) setState(() => _showIcon = false); });
    }
  }
  @override
  void dispose() { _iconTimer?.cancel(); _v?.dispose(); super.dispose(); }

  Future<void> _init() async {
    final v = VideoPlayerController.networkUrl(Uri.parse(absUrl(widget.api, widget.reel.videoUrl)));
    _v = v;
    try {
      await v.initialize();
      if (!mounted || _v != v) { await v.dispose(); return; }
      await v.setLooping(true);
      setState(() => _ready = true);
      _sync();
    } catch (_) {}
  }

  void _sync() {
    final v = _v; if (v == null || !_ready) return;
    v.setVolume(widget.muted ? 0 : 1);
    if (widget.active) { v.play(); } else { v.pause(); v.seekTo(Duration.zero); }
  }

  @override
  Widget build(BuildContext context) {
    final r = widget.reel;
    final poster = r.posterUrl ?? r.productImage;
    final v = _v;
    final bottom = MediaQuery.of(context).padding.bottom;
    return GestureDetector(
      behavior: HitTestBehavior.opaque,
      onTap: widget.onTap,
      child: Stack(fit: StackFit.expand, children: [
        if (poster != null) Image.network(absUrl(widget.api, poster), fit: BoxFit.cover, errorBuilder: (_, _, _) => const SizedBox.shrink()),
        if (v != null && _ready) FittedBox(fit: BoxFit.cover, clipBehavior: Clip.hardEdge,
          child: SizedBox(width: v.value.size.width, height: v.value.size.height, child: VideoPlayer(v))),
        if (v == null || !_ready) const Center(child: SizedBox(width: 28, height: 28, child: CircularProgressIndicator(strokeWidth: 2.5, color: Colors.white70))),
        const DecoratedBox(decoration: BoxDecoration(gradient: LinearGradient(begin: Alignment.topCenter, end: Alignment.bottomCenter,
          stops: [0, 0.18, 0.5, 1], colors: [Color(0x80000000), Color(0x00000000), Color(0x00000000), Color(0xE6000000)]))),
        if (v != null && _ready) Positioned(left: 12, right: 12, top: MediaQuery.of(context).padding.top + 62,
          child: ClipRRect(borderRadius: BorderRadius.circular(2), child: SizedBox(height: 3, child: VideoProgressIndicator(v, allowScrubbing: false, padding: EdgeInsets.zero,
            colors: const VideoProgressColors(playedColor: Colors.white, bufferedColor: Color(0x44FFFFFF), backgroundColor: Color(0x33FFFFFF)))))),
        IgnorePointer(child: AnimatedOpacity(opacity: _showIcon ? 1 : 0, duration: const Duration(milliseconds: 180),
          child: Center(child: Container(width: 80, height: 80, decoration: const BoxDecoration(color: Color(0x73000000), shape: BoxShape.circle),
            child: Icon(widget.muted ? Icons.volume_off_rounded : Icons.volume_up_rounded, color: Colors.white, size: 36))))),
        Positioned(left: 16, right: 16, bottom: 16 + bottom, child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          if (r.title.isNotEmpty && r.title != r.productTitle) Padding(padding: const EdgeInsets.only(bottom: 8),
            child: Text(r.title, style: const TextStyle(color: Colors.white70, fontSize: 14))),
          Container(
            padding: const EdgeInsets.all(10),
            decoration: BoxDecoration(color: Colors.white.withValues(alpha: 0.12), borderRadius: BorderRadius.circular(16), border: Border.all(color: Colors.white24)),
            child: Row(children: [
              if (r.productImage != null) ClipRRect(borderRadius: BorderRadius.circular(12),
                child: Image.network(absUrl(widget.api, r.productImage!), width: 48, height: 48, fit: BoxFit.cover, errorBuilder: (_, _, _) => const SizedBox(width: 48, height: 48))),
              if (r.productImage != null) const SizedBox(width: 12),
              Expanded(child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                Text(r.productTitle, maxLines: 2, overflow: TextOverflow.ellipsis, style: const TextStyle(color: Colors.white, fontWeight: FontWeight.w700, fontSize: 15)),
                if (r.price != null) Text(r.price!, style: const TextStyle(color: Colors.white, fontWeight: FontWeight.w800))
                else if (r.moq != null) Text(r.moq!, style: const TextStyle(color: Colors.white70, fontSize: 12)),
              ])),
            ]),
          ),
          const SizedBox(height: 12),
          SizedBox(width: double.infinity, child: FilledButton.icon(
            onPressed: widget.onShop,
            style: FilledButton.styleFrom(backgroundColor: Colors.white, foregroundColor: const Color(0xFF0F172A), padding: const EdgeInsets.symmetric(vertical: 15), shape: const StadiumBorder(),
              textStyle: const TextStyle(fontWeight: FontWeight.w800, fontSize: 15)),
            icon: const Icon(Icons.shopping_bag_outlined),
            label: const Text('Shop now · View product'),
          )),
        ])),
      ]),
    );
  }
}
