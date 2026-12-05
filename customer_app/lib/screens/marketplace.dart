import 'dart:async';

import 'package:flutter/material.dart';
import 'package:share_plus/share_plus.dart';

import '../api.dart';
import '../reels.dart';
import '../widgets.dart';
import 'support_chat.dart';
import 'premium.dart';

class MarketplaceTab extends StatefulWidget {
  const MarketplaceTab({super.key, required this.api, this.onSignIn, this.signedIn = false, this.header, this.onRefresh});
  final PortalApi api;
  /// Shown above the search (signed-in Home: the customer dashboard).
  final Widget? header;
  final Future<void> Function()? onRefresh;
  final VoidCallback? onSignIn;
  final bool signedIn;
  @override
  State<MarketplaceTab> createState() => _MarketplaceTabState();
}

class _MarketplaceTabState extends State<MarketplaceTab> {
  List<Json> _products = [];
  List<Json> _banners = [];
  String? _err;
  bool _loading = true;
  Json? _premium;
  final _q = TextEditingController();
  final _focus = FocusNode();
  // AI search (shown only when the server reports it enabled; otherwise the search bar is exactly the plain one).
  bool _ai = false;
  List<String> _examples = [];
  int _exampleIx = 0;
  Json? _aiRes;
  String? _aiNote;
  List<Json> _sugg = [];
  Timer? _rotate, _debounce;
  int _suggSeq = 0; // bumped on every submit so a late typeahead reply never reopens the list

  @override
  void initState() {
    super.initState();
    _load();
    widget.api.premiumPublic().then((d) { if (mounted) setState(() => _premium = d); }).catchError((Object _) {});
    _focus.addListener(() { if (mounted) setState(() { if (!_focus.hasFocus) _sugg = []; }); });
    widget.api.aiSearchStatus().then((s) {
      if (!mounted || s['enabled'] != true) return;
      setState(() { _ai = true; _examples = ((s['examples'] as List?) ?? []).map((e) => '$e').toList(); });
      if (_examples.length > 1) _rotate = Timer.periodic(const Duration(milliseconds: 3600), (_) { if (mounted && !_focus.hasFocus && _q.text.isEmpty) setState(() => _exampleIx = (_exampleIx + 1) % _examples.length); });
    });
  }
  @override
  void dispose() { _rotate?.cancel(); _debounce?.cancel(); _focus.dispose(); _q.dispose(); super.dispose(); }

  void _onType(String v) {
    _debounce?.cancel();
    if (!_ai || v.trim().length < 2) { if (_sugg.isNotEmpty) setState(() => _sugg = []); return; }
    final seq = ++_suggSeq;
    _debounce = Timer(const Duration(milliseconds: 200), () async {
      final r = await widget.api.aiSuggest(v.trim());
      if (mounted && seq == _suggSeq && _q.text.trim() == v.trim()) setState(() => _sugg = r.take(6).toList());
    });
  }

  /// AI search with a plain-search fallback on any error, rate limit or when the server answered without AI.
  Future<void> _search(String raw) async {
    final q = raw.trim();
    _debounce?.cancel(); _suggSeq++;
    setState(() { _sugg = []; });
    if (!_ai || q.length < 2) { setState(() { _aiRes = null; _aiNote = null; }); return _load(q); }
    setState(() { _loading = true; _err = null; _aiNote = null; });
    try {
      final r = await widget.api.aiSearch(q);
      if (!mounted) return;
      final data = ((r['data'] as List?) ?? []).cast<Json>();
      setState(() {
        _products = data; _loading = false;
        _aiRes = r['aiUsed'] == true ? r : null;
        _aiNote = r['aiUsed'] == true ? null : 'Showing standard search results.';
      });
    } catch (_) {
      await _load(q);
      if (mounted) setState(() { _aiRes = null; _aiNote = 'AI search is unavailable, showing standard results.'; });
    }
  }

  Widget _aiCard() {
    final r = _aiRes!;
    final chips = ((r['chips'] as List?) ?? []).cast<Json>();
    final refs = ((r['refinements'] as List?) ?? []).map((e) => '$e').toList();
    return Container(
      key: const Key('ai-understood'),
      margin: const EdgeInsets.only(top: 12), padding: const EdgeInsets.all(12),
      decoration: BoxDecoration(color: const Color(0xFFFFF7ED), borderRadius: BorderRadius.circular(16), border: Border.all(color: const Color(0xFFFED7AA))),
      child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
        Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
          const Icon(Icons.auto_awesome, size: 16, color: Color(0xFFF97316)), const SizedBox(width: 6),
          Expanded(child: Text.rich(TextSpan(children: [const TextSpan(text: 'AI understood: ', style: TextStyle(fontWeight: FontWeight.w700)), TextSpan(text: '${r['understood'] ?? ''}')]), style: const TextStyle(fontSize: 13))),
        ]),
        if (chips.isNotEmpty) Padding(padding: const EdgeInsets.only(top: 8), child: Wrap(spacing: 6, runSpacing: 6, children: [
          for (final c in chips) Chip(label: Text('${c['label']}', style: const TextStyle(fontSize: 11)), visualDensity: VisualDensity.compact, backgroundColor: Colors.white, padding: EdgeInsets.zero),
        ])),
        if (refs.isNotEmpty) Padding(padding: const EdgeInsets.only(top: 8), child: Wrap(spacing: 6, runSpacing: 6, children: [
          for (final t in refs) ActionChip(avatar: const Icon(Icons.auto_awesome, size: 12), label: Text(t, style: const TextStyle(fontSize: 11)), visualDensity: VisualDensity.compact, onPressed: () { _q.text = t; _search(t); }),
        ])),
      ]),
    );
  }

  Future<void> _load([String? q]) async {
    setState(() { _loading = true; _err = null; });
    try {
      final r = await Future.wait([
        widget.api.catalogProducts(q: q),
        widget.api.catalogBanners(),
      ]);
      if (!mounted) return;
      setState(() {
        _products = ((((r[0] as Json)['data'] as List?) ?? []).cast<Json>());
        _banners = (r[1] as List<Json>).where((b) => b['source'] != 'greeting').toList();
        _loading = false;
      });
    } catch (e) {
      if (mounted) setState(() { _err = e is PortalError ? e.message : 'Could not load the catalog.'; _loading = false; });
    }
  }

  @override
  Widget build(BuildContext context) {
    return RefreshIndicator(
      onRefresh: () async { await Future.wait([_search(_q.text), if (widget.onRefresh != null) widget.onRefresh!()]); },
      child: ListView(padding: const EdgeInsets.fromLTRB(16, 12, 16, 32), children: [
        if (widget.header != null) widget.header!,
        Row(children: [
          const Spacer(),
          TextButton.icon(
            onPressed: () {
              if (widget.signedIn) {
                Navigator.push(context, MaterialPageRoute<void>(builder: (_) => FavoritesScreen(api: widget.api)));
              } else if (widget.onSignIn != null) {
                widget.onSignIn!();
              }
            },
            icon: const Icon(Icons.favorite_border),
            label: const Text('Favourites'),
          ),
          if (widget.onSignIn != null) TextButton(onPressed: widget.onSignIn, child: const Text('Sign in')),
        ]),
        TextField(controller: _q, focusNode: _focus, textInputAction: TextInputAction.search, onChanged: _onType,
          decoration: InputDecoration(
            hintText: _ai && _examples.isNotEmpty ? _examples[_exampleIx % _examples.length] : 'Search products',
            hintMaxLines: 1,
            prefixIcon: Icon(_ai ? Icons.auto_awesome : Icons.search, color: _ai ? accent : Theme.of(context).colorScheme.onSurfaceVariant),
            suffixIcon: IconButton(icon: const Icon(Icons.arrow_forward), onPressed: () => _search(_q.text)),
            filled: true,
            border: OutlineInputBorder(borderRadius: BorderRadius.circular(999), borderSide: BorderSide.none),
            enabledBorder: OutlineInputBorder(borderRadius: BorderRadius.circular(999), borderSide: BorderSide.none),
            focusedBorder: OutlineInputBorder(borderRadius: BorderRadius.circular(999), borderSide: BorderSide(color: Theme.of(context).colorScheme.primary, width: 1.6)),
            contentPadding: const EdgeInsets.symmetric(horizontal: 8, vertical: 4)),
          onSubmitted: _search),
        if (_ai && _sugg.isNotEmpty) Card(margin: const EdgeInsets.only(top: 4), child: Column(children: [
          for (final sg in _sugg) ListTile(dense: true, visualDensity: VisualDensity.compact, leading: const Icon(Icons.search, size: 16), title: Text('${sg['label']}', maxLines: 1, overflow: TextOverflow.ellipsis),
            trailing: Text(sg['type'] == 'category' ? 'Category' : 'Product', style: TextStyle(fontSize: 10, color: Theme.of(context).colorScheme.onSurfaceVariant)),
            onTap: () {
              setState(() => _sugg = []);
              if (sg['type'] == 'product') { Navigator.push(context, MaterialPageRoute<void>(builder: (_) => ProductDetailScreen(api: widget.api, slug: '${sg['slug']}', signedIn: widget.signedIn, onSignIn: widget.onSignIn))); }
              else { _q.text = '${sg['label']}'; _search('${sg['label']}'); }
            }),
        ])),
        if (_aiRes != null) _aiCard(),
        if (_aiNote != null) Padding(padding: const EdgeInsets.only(top: 8), child: Text(_aiNote!, style: TextStyle(fontSize: 12, color: Theme.of(context).colorScheme.onSurfaceVariant))),
        ReelsStrip(api: widget.api, openProduct: (ctx, slug) => Navigator.push(ctx, MaterialPageRoute(builder: (_) => ProductDetailScreen(api: widget.api, slug: slug, signedIn: widget.signedIn, onSignIn: widget.onSignIn)))),
        const SizedBox(height: 12),
        _premiumHomeCards(),
        CatalogGreetingBanner(api: widget.api),
        if (_banners.isNotEmpty) ...[
          const SizedBox(height: 12),
          SizedBox(height: 160, child: PageView(children: [
            for (final b in _banners)
              Padding(padding: const EdgeInsets.only(right: 8), child: ClipRRect(borderRadius: BorderRadius.circular(16), child: _banner(b))),
          ])),
        ],
        const SizedBox(height: 16),
        Text('For you', style: Theme.of(context).textTheme.headlineSmall?.copyWith(fontWeight: FontWeight.w700)),
        if (_loading) GridView.count(shrinkWrap: true, physics: const NeverScrollableScrollPhysics(), crossAxisCount: 2, childAspectRatio: 0.72, crossAxisSpacing: 12, mainAxisSpacing: 12, children: [
            for (var i = 0; i < 4; i++) const Card(child: Padding(padding: EdgeInsets.all(10), child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [Expanded(child: SeSkeleton(radius: 12)), SizedBox(height: 10), SeSkeleton(height: 14), SizedBox(height: 8), SeSkeleton(width: 80, height: 12)]))),
          ]),
        if (_err != null) Padding(padding: const EdgeInsets.all(16), child: Text(_err!, style: const TextStyle(color: Colors.red))),
        if (!_loading)
          GridView.count(shrinkWrap: true, physics: const NeverScrollableScrollPhysics(), crossAxisCount: 2, childAspectRatio: 0.72, crossAxisSpacing: 12, mainAxisSpacing: 12, children: [
            for (final p in _products) _card(p),
          ]),
        if (!_loading && _products.isEmpty && _err == null) const SeEmpty(icon: Icons.storefront_outlined, message: 'No products published yet.'),
      ]),
    );
  }


  Json? _svc(String key) {
    final services = _premium?['services'];
    if (services is Map && services[key] is Map) return Map<String, dynamic>.from(services[key] as Map);
    if (key == 'FIND_SUPPLIER') return _premium;
    return null;
  }

  Widget _premiumHomeCards() {
    Widget card(String key, String title, String body, IconData icon, {Key? widgetKey}) {
      final s = _svc(key);
      final free = s?['billingMode'] != 'paid';
      final opening = s?['paymentsOpeningSoon'] == true;
      final promo = '${s?['promo'] ?? (opening ? 'Payments opening soon — this request is free for now' : 'Premium · Free for a limited time')}';
      return Expanded(child: Card(key: widgetKey, color: brand.withValues(alpha: .08), elevation: 0, child: InkWell(
        onTap: () {
          if (!widget.signedIn) { widget.onSignIn?.call(); return; }
          Navigator.push(context, MaterialPageRoute<void>(builder: (_) => PremiumNewScreen(api: widget.api, serviceType: key)));
        },
        child: Padding(padding: const EdgeInsets.all(12), child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Icon(icon, color: accent, size: 22),
          const SizedBox(height: 8),
          Text(free && s?['paymentsOpeningSoon'] != true ? '$title · Free' : title, style: const TextStyle(fontWeight: FontWeight.w700)),
          const SizedBox(height: 4),
          Text(free ? promo : body, style: TextStyle(fontSize: 11, color: Theme.of(context).colorScheme.onSurfaceVariant), maxLines: 3, overflow: TextOverflow.ellipsis),
        ])),
      )));
    }
    return Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
      card('SOURCE_PRODUCT', 'Source a product — ₹999', 'We source and procure it, then quote through the usual order flow', Icons.inventory_2_outlined, widgetKey: const Key('home-source-product')),
    ]);
  }

  Widget _banner(Json b) {
    final url = '${b['imageUrl'] ?? b['mobileUrl'] ?? ''}';
    if (url.isEmpty) {
      return ColoredBox(color: brandDark, child: Center(child: Padding(padding: const EdgeInsets.all(16), child: Text('${b['altText'] ?? ''}', style: const TextStyle(color: Colors.white, fontSize: 18, fontWeight: FontWeight.w600), textAlign: TextAlign.center))));
    }
    return Stack(fit: StackFit.expand, children: [
      Image.network(url.startsWith('http') ? url : widget.api.base.replace(path: url).toString(), fit: BoxFit.cover),
      const DecoratedBox(decoration: BoxDecoration(gradient: LinearGradient(begin: Alignment.topCenter, end: Alignment.bottomCenter, colors: [Color(0x00000000), Color(0x66000000)]))),
      Align(alignment: Alignment.bottomLeft, child: Padding(padding: const EdgeInsets.all(12), child: Text('${b['altText'] ?? ''}', style: const TextStyle(color: Colors.white, fontWeight: FontWeight.w600)))),
    ]);
  }

  Widget _card(Json p) {
    final images = (p['images'] as List?) ?? [];
    Json? cover;
    for (final im in images) {
      final m = im as Json;
      cover ??= m;
      if (m['cover'] == true) { cover = m; break; }
    }
    final url = cover == null ? '' : '${cover['cardUrl'] ?? cover['url'] ?? ''}';
    final sample = p['isSample'] == true;
    final price = _price(p);
    return InkWell(
      onTap: () => Navigator.push(context, MaterialPageRoute(builder: (_) => ProductDetailScreen(api: widget.api, slug: '${p['slug']}', signedIn: widget.signedIn, onSignIn: widget.onSignIn))),
      child: Container(decoration: BoxDecoration(color: Theme.of(context).cardTheme.color ?? Theme.of(context).colorScheme.surface, borderRadius: BorderRadius.circular(16), border: Border.all(color: Theme.of(context).dividerColor), boxShadow: [BoxShadow(color: Theme.of(context).colorScheme.shadow.withValues(alpha: 0.06), blurRadius: 12, offset: const Offset(0, 4))]),
        child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Expanded(child: Stack(children: [
            Positioned.fill(child: ClipRRect(borderRadius: const BorderRadius.vertical(top: Radius.circular(16)), child: url.isEmpty ? const ColoredBox(color: Color(0xFFF1F5F9)) : Image.network(url.startsWith('http') ? url : widget.api.base.replace(path: url).toString(), fit: BoxFit.cover))),
            if (sample) Positioned(left: 8, top: 8, child: Container(padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 2), decoration: BoxDecoration(color: Colors.white, borderRadius: BorderRadius.circular(99)), child: const Text('SAMPLE', style: TextStyle(fontSize: 10, fontWeight: FontWeight.w700, color: brandDark)))),
          ])),
          Padding(padding: const EdgeInsets.all(10), child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
            Text('${p['title'] ?? ''}', maxLines: 2, overflow: TextOverflow.ellipsis, style: const TextStyle(fontWeight: FontWeight.w600)),
            const SizedBox(height: 4),
            Text(price, style: const TextStyle(color: brandDark, fontWeight: FontWeight.w600)),
          ])),
        ])),
    );
  }

  String _price(Json p) {
    try {
      final amounts = (((p['price'] as Json?)?['amounts'] as Json?)?['INR'] as Json?);
      final min = amounts?['min'];
      if (min == null) return 'Get quote';
      return '₹$min';
    } catch (_) { return 'Get quote'; }
  }
}

class ProductDetailScreen extends StatefulWidget {
  const ProductDetailScreen({super.key, required this.api, required this.slug, required this.signedIn, this.onSignIn});
  final PortalApi api;
  final String slug;
  final bool signedIn;
  final VoidCallback? onSignIn;
  @override
  State<ProductDetailScreen> createState() => _ProductDetailScreenState();
}

class _ProductDetailScreenState extends State<ProductDetailScreen> {
  Json? _p;
  String? _err;
  int _img = 0;
  bool _fav = false;
  List<Json> _related = [];
  final _qty = TextEditingController(), _msg = TextEditingController();
  String? _result;

  @override
  void initState() {
    super.initState();
    widget.api.catalogProduct(widget.slug).then((p) async {
      if (!mounted) return;
      setState(() => _p = p);
      try {
        final rel = await widget.api.catalogRelated(widget.slug);
        if (mounted) setState(() => _related = rel);
      } catch (_) {}
      if (widget.signedIn) {
        try {
          final ids = await widget.api.favoriteIds();
          if (mounted) setState(() => _fav = ids.contains('${p['id']}'));
        } catch (_) {}
      }
    }).catchError((e) { if (mounted) setState(() => _err = e is PortalError ? e.message : 'Not found'); });
  }
  @override
  void dispose() { _qty.dispose(); _msg.dispose(); super.dispose(); }

  Widget _gallery(Json p) {
    final images = ((p['images'] as List?) ?? []).cast<Json>();
    if (images.isEmpty) return const SizedBox(height: 220, child: ColoredBox(color: Color(0xFFF1F5F9)));
    return Column(children: [
      SizedBox(height: 280, child: PageView.builder(
        itemCount: images.length,
        onPageChanged: (i) => setState(() => _img = i),
        itemBuilder: (c, i) {
          final im = images[i];
          final url = '${im['url'] ?? im['cardUrl'] ?? ''}';
          final src = url.startsWith('http') ? url : widget.api.base.replace(path: url).toString();
          return InteractiveViewer(minScale: 1, maxScale: 4, child: url.isEmpty
            ? const ColoredBox(color: Color(0xFFF1F5F9))
            : Image.network(src, fit: BoxFit.contain));
        },
      )),
      if (images.length > 1) Padding(padding: const EdgeInsets.only(top: 8), child: Row(mainAxisAlignment: MainAxisAlignment.center, children: [
        for (var i = 0; i < images.length; i++)
          Container(width: i == _img ? 16 : 6, height: 6, margin: const EdgeInsets.symmetric(horizontal: 2),
            decoration: BoxDecoration(color: i == _img ? brandDark : const Color(0xFFCBD5E1), borderRadius: BorderRadius.circular(99))),
      ])),
      Padding(padding: const EdgeInsets.only(top: 4), child: Text('${_img + 1} / ${images.length}', style: const TextStyle(fontSize: 12, color: Color(0xFF64748B)))),
    ]);
  }

  List<Widget> _productReels(Json p) {
    final reels = reelsOnProduct(p);
    if (reels.isEmpty) return const [];
    return [
      const SizedBox(height: 16),
      const Text('Trending video', style: TextStyle(fontWeight: FontWeight.w700, fontSize: 16)),
      const SizedBox(height: 8),
      SizedBox(
        key: const Key('product-reels'),
        height: 220,
        child: ListView.separated(
          scrollDirection: Axis.horizontal,
          itemCount: reels.length,
          separatorBuilder: (_, _) => const SizedBox(width: 10),
          itemBuilder: (c, i) => SizedBox(
            width: 124,
            child: ReelCard(
              api: widget.api,
              reel: reels[i],
              active: i == 0,
              showProductLink: false,
              onTap: () => openReelsViewer(c, widget.api, reels, i, (ctx, slug) {
                if (slug == widget.slug || !ctx.mounted) return;
                Navigator.push(ctx, MaterialPageRoute<void>(builder: (_) => ProductDetailScreen(api: widget.api, slug: slug, signedIn: widget.signedIn, onSignIn: widget.onSignIn)));
              }),
              onViewProduct: () {},
            ),
          ),
        ),
      ),
    ];
  }

  Future<void> _enquire() async {
    try {
      final r = await widget.api.catalogEnquire('${_p!['id']}', {
        if (_qty.text.trim().isNotEmpty) 'quantity': num.tryParse(_qty.text.trim()),
        if (_msg.text.trim().isNotEmpty) 'message': _msg.text.trim(),
      });
      if (mounted) setState(() => _result = 'Request sent. Reference ${r['reference'] ?? r['data']?['leadRef'] ?? ''}');
    } catch (e) {
      if (mounted) setState(() => _result = e is PortalError ? e.message : 'Could not send the enquiry');
    }
  }

  @override
  Widget build(BuildContext context) {
    final p = _p;
    return Scaffold(
      appBar: AppBar(title: Text(p?['title'] as String? ?? 'Product'), actions: [
        IconButton(
          key: const Key('favorite-toggle'),
          tooltip: _fav ? 'Remove from favourites' : 'Save to favourites',
          icon: Icon(_fav ? Icons.favorite : Icons.favorite_border, color: _fav ? const Color(0xFFEA580C) : null),
          onPressed: () async {
            if (!widget.signedIn) { widget.onSignIn?.call(); return; }
            final id = '${_p?['id'] ?? ''}';
            if (id.isEmpty) return;
            try {
              if (_fav) { await widget.api.favoriteRemove(id); } else { await widget.api.favoriteAdd(id); }
              if (mounted) setState(() => _fav = !_fav);
            } catch (_) {}
          },
        ),
        IconButton(
          key: const Key('share-whatsapp'),
          tooltip: 'Share on WhatsApp',
          icon: const Icon(Icons.share),
          onPressed: p == null ? null : () async {
            final link = 'https://sourceeasy.in/p/${widget.slug}';
            final text = '${p['title']}\n$link';
            await SharePlus.instance.share(ShareParams(text: text, subject: '${p['title']}', title: '${p['title']}'));
          },
        ),
      ]),
      body: p == null
          ? Center(child: _err == null ? const CircularProgressIndicator() : Text(_err!))
          : ListView(padding: const EdgeInsets.all(16), children: [
              _gallery(p),
              ..._productReels(p),
              const SizedBox(height: 16),
              if (p['isSample'] == true) const Text('SAMPLE', style: TextStyle(fontWeight: FontWeight.w700, color: brandDark)),
              Text('${p['title']}', style: Theme.of(context).textTheme.headlineSmall?.copyWith(fontWeight: FontWeight.w700)),
              if (p['summary'] != null) Padding(padding: const EdgeInsets.only(top: 8), child: Text('${p['summary']}')),
              if (((p['tiers'] as List?) ?? []).isNotEmpty) ...[
                const SizedBox(height: 16),
                const Text('Volume prices', style: TextStyle(fontWeight: FontWeight.w700)),
                const SizedBox(height: 8),
                ...(((p['tiers'] as List?) ?? []).cast<Json>()).map((t) {
                  final amounts = (t['amounts'] as Json?) ?? {};
                  final qty = '${t['minQty'] ?? ''}${t['maxQty'] != null ? '–${t['maxQty']}' : '+'} ${p['unit'] ?? 'pcs'}';
                  final usd = amounts['USD']; final cny = amounts['CNY']; final inr = amounts['INR'];
                  return Padding(padding: const EdgeInsets.only(bottom: 4), child: Text('$qty  ·  USD ${usd ?? '—'}  ·  RMB ${cny ?? '—'}  ·  INR ${inr ?? '—'}'));
                }),
              ],
              const SizedBox(height: 16),
              const Text('Request a quote', style: TextStyle(fontWeight: FontWeight.w700)),
              // Requests are for verified, signed-in customers only (manual verification by the Source Easy team).
              if (!widget.signedIn) ...[
                const SizedBox(height: 6),
                const Text('Log in or register to raise a request. Our team verifies new accounts by phone and emails the login details.', key: Key('enquire-login-required')),
                const SizedBox(height: 10),
                FilledButton(key: const Key('enquire-sign-in'), onPressed: widget.onSignIn, child: const Text('Log in or register')),
              ] else ...[
                TextField(controller: _qty, decoration: const InputDecoration(labelText: 'Quantity'), keyboardType: TextInputType.number),
                TextField(controller: _msg, decoration: const InputDecoration(labelText: 'Message'), maxLines: 3),
                const SizedBox(height: 12),
                FilledButton(key: const Key('enquire-submit'), onPressed: _enquire, child: const Text('Request quote')),
              ],
              const SizedBox(height: 8),
              OutlinedButton.icon(
                onPressed: () => Navigator.push(context, MaterialPageRoute<void>(builder: (_) => SupportChatScreen(
                  api: widget.api,
                  signedIn: widget.signedIn,
                  productId: '${p['id'] ?? ''}',
                  productSlug: widget.slug,
                  productTitle: '${p['title'] ?? ''}',
                  source: 'product',
                ))),
                icon: const Icon(Icons.chat_bubble_outline),
                label: const Text('Chat'),
              ),
              if (_result != null) Padding(padding: const EdgeInsets.only(top: 8), child: Text(_result!)),
              if (_related.isNotEmpty) ...[
                const SizedBox(height: 28),
                const Text('Related products', style: TextStyle(fontWeight: FontWeight.w700, fontSize: 18)),
                const SizedBox(height: 12),
                ..._related.map((r) => ListTile(
                  contentPadding: EdgeInsets.zero,
                  title: Text('${r['title'] ?? ''}'),
                  subtitle: Text((r['isSample'] == true) ? 'Sample' : ''),
                  onTap: () => Navigator.push(context, MaterialPageRoute<void>(builder: (_) => ProductDetailScreen(api: widget.api, slug: '${r['slug']}', signedIn: widget.signedIn, onSignIn: widget.onSignIn))),
                )),
              ],
            ]),
    );
  }
}

/// Festival greeting on the catalog home, separate from the product banner carousel.
/// Close hides it for this app session. Uses the public greetings feed so guests can see it too.
final _closedGreetings = <String>{};

class CatalogGreetingBanner extends StatefulWidget {
  const CatalogGreetingBanner({super.key, required this.api});
  final PortalApi api;
  @override
  State<CatalogGreetingBanner> createState() => _CatalogGreetingBannerState();
}

class _CatalogGreetingBannerState extends State<CatalogGreetingBanner> {
  Json? _g;

  @override
  void initState() { super.initState(); _load(); }

  Future<void> _load() async {
    try {
      final feed = await widget.api.catalogGreetings();
      final now = DateTime.now();
      final live = feed.where((g) {
        if (_closedGreetings.contains('${g['id']}:${g['version']}')) return false;
        final img = '${g['imageDesktop'] ?? g['imageMobile'] ?? ''}';
        if (img.isEmpty) return false;
        final s = DateTime.tryParse('${g['startsAt']}'), e = DateTime.tryParse('${g['endsAt']}');
        return s != null && e != null && !s.isAfter(now) && e.isAfter(now);
      }).toList()
        ..sort((a, b) => ((b['priority'] as num?) ?? 0).compareTo((a['priority'] as num?) ?? 0));
      if (mounted) setState(() => _g = live.isEmpty ? null : live.first);
    } catch (_) {
      if (mounted) setState(() => _g = null);
    }
  }

  String _src(Json g) {
    final path = '${g['imageMobile'] ?? g['imageDesktop'] ?? ''}';
    if (path.isEmpty) return '';
    return path.startsWith('http') ? path : widget.api.base.resolve(path).toString();
  }

  @override
  Widget build(BuildContext context) {
    final g = _g;
    if (g == null) return const SizedBox.shrink();
    final url = _src(g);
    if (url.isEmpty) return const SizedBox.shrink();
    return Padding(padding: const EdgeInsets.only(top: 12), child: Semantics(container: true, label: 'Festival greeting', child: ClipRRect(
      borderRadius: BorderRadius.circular(16),
      child: Stack(children: [
        Image.network(url, width: double.infinity, fit: BoxFit.contain, semanticLabel: '${g['alt'] ?? ''}'),
        if (g['dismissible'] == true) Positioned(right: 4, top: 4, child: IconButton(
          key: const Key('catalog-greeting-close'), tooltip: 'Close greeting', color: Colors.white,
          style: IconButton.styleFrom(backgroundColor: const Color(0x990F172A)),
          icon: const Icon(Icons.close),
          onPressed: () { _closedGreetings.add('${g['id']}:${g['version']}'); setState(() => _g = null); },
        )),
      ]),
    )));
  }
}


class FavoritesScreen extends StatefulWidget {
  const FavoritesScreen({super.key, required this.api});
  final PortalApi api;
  @override
  State<FavoritesScreen> createState() => _FavoritesScreenState();
}

class _FavoritesScreenState extends State<FavoritesScreen> {
  List<Json>? _items;
  String? _err;

  @override
  void initState() { super.initState(); _load(); }

  Future<void> _load() async {
    try {
      final items = await widget.api.favoriteList();
      if (mounted) setState(() { _items = items; _err = null; });
    } catch (e) {
      if (mounted) setState(() => _err = e is PortalError ? e.message : 'Could not load favourites');
    }
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(title: const Text('Saved favourites')),
      body: _err != null
          ? Center(child: Text(_err!))
          : _items == null
              ? const Center(child: CircularProgressIndicator())
              : _items!.isEmpty
                  ? const Center(child: Padding(padding: EdgeInsets.all(24), child: Text('You have not saved any products yet. Open a product and tap the heart.', textAlign: TextAlign.center)))
                  : ListView.separated(
                      padding: const EdgeInsets.all(16),
                      itemCount: _items!.length,
                      separatorBuilder: (_, __) => const Divider(height: 1),
                      itemBuilder: (c, i) {
                        final p = _items![i];
                        return ListTile(
                          title: Text('${p['title'] ?? ''}'),
                          subtitle: Text(p['isSample'] == true ? 'Sample' : (p['category'] is Map ? '${(p['category'] as Json)['name'] ?? ''}' : '')),
                          onTap: () => Navigator.push(c, MaterialPageRoute<void>(builder: (_) => ProductDetailScreen(api: widget.api, slug: '${p['slug']}', signedIn: true))),
                        );
                      },
                    ),
    );
  }
}
