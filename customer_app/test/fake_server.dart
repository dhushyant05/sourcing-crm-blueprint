import 'dart:convert';

import 'package:http/http.dart' as http;
import 'package:http/testing.dart';

/// Minimal in-memory stand-in for /api/portal/* used by the tests (no network).
class FakeServer {
  final calls = <String>[];
  String password = 'temp-pass-1';
  bool mustChange = true;
  int tokenN = 0;
  String? validToken;
  final requests = <Map<String, dynamic>>[];
  final ships = <Map<String, dynamic>>[];
  List<Map<String, dynamic>> greetings = [];
  /// Freight accept bodies received; when [fqStale] the quote is "edited" first and the accept is refused like the server does.
  final fqAccepts = <Map>[];
  bool fqStale = false;
  // Registration (email code) and premium sourcing.
  bool signupEnabled = false;
  final signupBodies = <Map>[];
  final premium = <Map<String, dynamic>>[];
  final premiumPays = <String>[];
  bool premiumPaid = false;
  bool premiumFree = false;
  int renewals = 0;
  /// In-app notification centre + dashboard.
  final notifs = <Map<String, dynamic>>[];
  final pollCalls = <String?>[];
  /// Support desk presence + the customer's own heartbeat.
  bool deskOnline = false;
  int presenceBeats = 0;
  int pollStatus = 200;
  Map<String, dynamic>? dashboard;
  Map<String, dynamic>? warehouse;
  final dropTracking = <Map>[];
  Map<String, dynamic> prefs = {'email': true, 'push': true, 'emailAvailable': false, 'pushAvailable': false};

  http.Response _j(Object b, [int s = 200]) => http.Response(jsonEncode(b), s, headers: {'content-type': 'application/json'});
  Map<String, dynamic> get me => {'name': 'Asha', 'phone': '9876543210', 'email': null, 'mustChangePassword': mustChange, 'company': 'Asha Traders', 'city': 'Chennai'};

  late final client = MockClient((req) async {
    final p = req.url.path;
    calls.add('${req.method} $p');
    if (p == '/api/public/greetings') return _j({'data': greetings});
    if (p == '/api/public/catalog/products') return _j({'data': [], 'total': 0, 'limit': 48, 'offset': 0});
    if (p == '/api/public/catalog/banners') return _j({'data': [], 'direction': 'LTR', 'intervalSeconds': 5});
    if (p == '/api/public/catalog/status') return _j({'homepageEnabled': true, 'hasPublished': true, 'showMarketplace': true});
    if (p.endsWith('/related') && p.startsWith('/api/public/catalog/products/')) return _j({'data': []});
    if (p.startsWith('/api/public/catalog/products/')) return _j({'data': {'id': 'p1', 'slug': 'demo', 'title': 'Demo', 'images': [], 'price': {}}});
    if (p == '/api/public/premium') return _j({'data': premiumFree ? premiumInfoFree : premiumInfo});
    if (!p.startsWith('/api/portal/')) return _j({'error': 'staff endpoint called'}, 500);
    if (p == '/api/portal/auth/register/status') return _j({'data': {'enabled': signupEnabled, 'email': signupEnabled, 'mobile': false, 'codeLength': 6, 'validityMinutes': 5, 'resendSeconds': 30}});
    if (p == '/api/portal/auth/register/otp/generate') { if (!signupEnabled) return _j({'error': 'off'}, 503); return _j({'message': 'OTP is generated and sent to your email', 'resendInSec': 30, 'expiresInSec': 300}); }
    if (p == '/api/portal/auth/register/otp/verify') {
      final b = jsonDecode(req.body) as Map;
      return b['otp'] == '123456' ? _j({'message': 'OTP is verified', 'ticket': 'tkt'}) : _j({'error': 'Invalid OTP'}, 400);
    }
    if (p == '/api/portal/auth/register') {
      final b = jsonDecode(req.body) as Map; signupBodies.add(b);
      if (b['phone'] == '9845012345') return _j({'error': 'We could not register these details. If you already have an account, sign in or contact Source Easy.', 'code': 'exists'}, 409);
      return _j({'ok': true, 'status': 'PENDING', 'message': 'Thanks, our team will call you to verify and email your login details.'}, 202);
    }
    if (p == '/api/portal/auth/login') {
      final b = jsonDecode(req.body) as Map;
      if (b['phone'] != '9876543210' || b['password'] != password) return _j({'error': 'Invalid mobile number or password'}, 401);
      validToken = 'tok${++tokenN}';
      return _j({'token': validToken, 'customer': {'name': 'Asha', 'mustChangePassword': mustChange}});
    }
    if (req.headers['authorization'] != 'Bearer $validToken') return _j({'error': 'Please sign in again'}, 401);
    if (p == '/api/portal/me') return _j({'data': me});
    if (p == '/api/portal/me/renew') { renewals++; validToken = 'tok${++tokenN}'; return _j({'token': validToken}); }
    if (p == '/api/portal/me/password') {
      final b = jsonDecode(req.body) as Map;
      if (b['currentPassword'] != password) return _j({'error': 'Current password is wrong'}, 400);
      password = b['newPassword'] as String; mustChange = false; validToken = 'tok${++tokenN}';
      return _j({'token': validToken, 'data': me});
    }
    if (mustChange) return _j({'error': 'Please change your temporary password first', 'code': 'password_change'}, 403);
    if (p == '/api/portal/presence/heartbeat') { presenceBeats++; return _j({'ok': true}); }
    if (p == '/api/portal/support/status') return _j({'data': {'online': deskOnline, 'message': deskOnline ? 'We usually reply in a few minutes.' : "Leave a message and we'll reply soon.", 'challenge': 'c'}});
    if (p == '/api/portal/support/conversations') return _j({'data': []});
    if (p == '/api/portal/catalog/favorites/ids') return _j({'data': []});
    if (p == '/api/portal/catalog/favorites' || p.startsWith('/api/portal/catalog/favorites/')) {
      if (req.method == 'DELETE') return http.Response('', 204);
      if (req.method == 'PUT') return _j({'ok': true}, 201);
      return _j({'data': []});
    }
    if (p == '/api/portal/premium') return _j({'data': {'info': premiumFree ? premiumInfoFree : premiumInfo, 'requests': premium, 'contact': {'email': 'asha@example.test', 'phone': '9876543210'}}});
    if (p == '/api/portal/premium/quote') return _j({'data': premiumFree ? premiumPriceFree : premiumPrice});
    if (p == '/api/portal/premium/requests' && req.method == 'POST') {
      final r = premiumFree
        ? {'id': 'PR1', 'reference': 'PS-2026-0001', 'product': 'Steel bottle', 'category': null, 'urgency': 'STANDARD', 'status': 'IN_REVIEW', 'statusLabel': 'In review', 'billingMode': 'free',
            'promo': 'Payments opening soon — this request is free for now',
            'price': premiumPriceFree, 'topup': null, 'createdAt': '2026-11-29T05:30:00Z', 'paid': true, 'canPay': false, 'canPayTopup': false, 'canCancel': true, 'result': null, 'sharedAt': null, 'timeline': []}
        : {'id': 'PR1', 'reference': 'PS-2026-0001', 'product': 'Steel bottle', 'category': null, 'urgency': 'STANDARD', 'status': 'AWAITING_PAYMENT', 'statusLabel': 'Awaiting payment', 'billingMode': 'paid',
        'price': premiumPrice, 'topup': null, 'createdAt': '2026-11-29T05:30:00Z', 'paid': false, 'canPay': true, 'canPayTopup': false, 'canCancel': true, 'result': null, 'sharedAt': null, 'timeline': []};
      premium.add(r); return _j({'data': r}, 201);
    }
    final pp = RegExp(r'^/api/portal/premium/requests/(\w+)/pay$').firstMatch(p);
    if (pp != null) { premiumPays.add(pp.group(1)!); return _j({'data': {'orderId': 'PS-2026-0001-P1-abc123', 'paymentSessionId': 'session_test_123456', 'mode': 'test', 'total': 999, 'gateway': 'razorpay', 'keyId': 'rzp_test_xxxxxxxx', 'amount': 99900}}); }
    if (p.startsWith('/api/portal/premium/payments/') && p.endsWith('/verify')) {
      final r = premium.first;
      if (premiumPaid) { r..['status'] = 'PAID'..['statusLabel'] = 'Paid'..['paid'] = true..['canPay'] = false..['canCancel'] = false; }
      return _j({'data': {'paymentStatus': premiumPaid ? 'PAID' : 'ACTIVE', 'request': r}});
    }
    if (p.startsWith('/api/portal/premium/requests/')) return _j({'data': premium.firstWhere((r) => p.endsWith('/${r['id']}'))});
    if (p == '/api/portal/requests') return _j({'data': requests});
    if (p.startsWith('/api/portal/requests/')) return _j({'data': requests.firstWhere((r) => p.endsWith('/${r['id']}'))});
    if (p == '/api/portal/china-warehouse') return _j({'data': warehouse ?? {'configured': false, 'warehouse': null, 'markingCode': 'SE-ABC234', 'notice': null}});
    if (p.startsWith('/api/portal/shipping-requests/') && p.endsWith('/tracking')) {
      final id = p.split('/')[4]; final b = jsonDecode(req.body) as Map; dropTracking.add(b);
      final r = ships.firstWhere((r) => r['id'] == id); (r['dropShip'] as Map)['chinaTrackingNumber'] = b['chinaTrackingNumber'];
      return _j({'data': r});
    }
    if (p == '/api/portal/shipping-requests') return _j({'data': ships});
    if (p.startsWith('/api/portal/shipping-requests/')) return _j({'data': ships.firstWhere((r) => p.endsWith('/${r['id']}'))});
    if (p == '/api/portal/notifications') return _j({'data': {'unread': notifs.where((n) => n['read'] != true).length, 'data': notifs}});
    if (p == '/api/portal/notifications/poll') {
      // Mirrors the server: unread alerts newer than `since` when the customer's App notifications choice is on; cursor = newest alert time.
      pollCalls.add(req.url.queryParameters['since']);
      if (pollStatus != 200) return _j({'error': 'poll failed'}, pollStatus);
      final since = DateTime.tryParse(req.url.queryParameters['since'] ?? '');
      final newest = notifs.map((n) => DateTime.parse('${n['createdAt']}')).fold<DateTime?>(null, (a, b) => a == null || b.isAfter(a) ? b : a);
      final rows = since == null || prefs['push'] != true ? [] : notifs.where((n) => n['read'] != true && DateTime.parse('${n['createdAt']}').isAfter(since)).toList().reversed.take(10).toList();
      return _j({'data': {'push': prefs['push'] == true, 'unread': notifs.where((n) => n['read'] != true).length, 'cursor': (newest ?? DateTime.utc(2026, 12, 1)).toUtc().toIso8601String(), 'serverTime': DateTime.utc(2026, 12, 6).toIso8601String(), 'data': rows}});
    }
    if (p == '/api/portal/notifications/unread') return _j({'data': {'unread': notifs.where((n) => n['read'] != true).length}});
    if (p == '/api/portal/notifications/read-all') { for (final n in notifs) { n['read'] = true; } return _j({'ok': true, 'unread': 0}); }
    final nr = RegExp(r'^/api/portal/notifications/(\w+)/read$').firstMatch(p);
    if (nr != null) { for (final n in notifs) { if (n['id'] == nr.group(1)) n['read'] = true; } return _j({'ok': true}); }
    if (p == '/api/portal/dashboard') return dashboard == null ? _j({'error': 'Not found'}, 404) : _j({'data': dashboard});
    if (p == '/api/portal/reject-reasons') return _j({'data': ['PRICE', 'OTHER']});
    if (p == '/api/portal/greetings') return _j({'data': greetings});
    if (p == '/api/portal/me/notifications') {
      if (req.method == 'PUT') prefs = {...prefs, ...(jsonDecode(req.body) as Map<String, dynamic>)};
      return _j({'data': prefs});
    }
    final fqa = RegExp(r'^/api/portal/freight-quotes/(\w+)/accept$').firstMatch(p);
    if (fqa != null) {
      final b = jsonDecode(req.body) as Map; fqAccepts.add(b);
      final r = ships.first; final q = (r['freightQuotes'] as List).first as Map;
      if (fqStale) { q['amount'] = 48000; q['version'] = 2; return _j({'error': 'This quote was updated. Please review the new amount and terms before accepting.', 'code': 'stale'}, 409); }
      if (b['version'] != q['version'] || b['amount'] != q['amount'] || b['currency'] != q['currency']) return _j({'error': 'stale', 'code': 'stale'}, 409);
      q['status'] = 'ACCEPTED'; q['canDecide'] = false; r['status'] = 'ACCEPTED';
      return _j({'data': r});
    }
    final acc = RegExp(r'^/api/portal/quotes/(\w+)/accept$').firstMatch(p);
    if (acc != null) {
      final r = requests.first; final q = (r['quotes'] as List).first as Map;
      q['status'] = 'ACCEPTED'; q['canDecide'] = false; r['quotesWaiting'] = 0;
      return _j({'data': r});
    }
    if (p.endsWith('/pdf')) return http.Response.bytes(utf8.encode('%PDF-1.4 fake'), 200, headers: {'content-type': 'application/pdf'});
    return _j({'error': 'Not found'}, 404);
  });
}

Map<String, dynamic> quoteRequest() => {
      'id': 'L1', 'type': 'SOURCING', 'reference': 'SE-2611-0001', 'product': 'Brass lamps', 'quantity': 500, 'unit': 'pcs', 'createdAt': '2026-11-01T05:30:00Z',
      'stage': 'QUOTE_READY', 'stageIndex': 2, 'closed': false, 'quotesWaiting': 1, 'files': [], 'timeline': [{'at': '2026-11-01T05:30:00Z', 'kind': 'CREATED', 'text': 'Request received'}],
      'quotes': [{'id': 'Q1', 'label': 'SE-2611-0001-Q1', 'product': 'Brass lamps', 'status': 'SENT', 'qty': 500, 'unitPrice': 120, 'currency': 'INR', 'total': 60000, 'moq': null,
        'leadTime': '30 days', 'validity': null, 'pdfUrl': '/api/portal/quotes/Q1/pdf', 'canDecide': true}],
      'orders': [{'id': 'O1', 'product': 'Brass lamps', 'qty': 500, 'value': 60000, 'currency': 'INR', 'paymentStatus': 'PARTIAL', 'createdAt': '2026-11-02T05:30:00Z', 'shipment': null}],
    };

Map<String, dynamic> freightShip() => {
      'id': 'S1', 'type': 'SHIPPING', 'reference': 'SH-2611-0001', 'kind': 'FREIGHT_ONLY', 'status': 'QUOTED', 'goods': 'Lamps', 'quantity': null, 'unit': null, 'destCity': 'Chennai',
      'createdAt': '2026-11-01T05:30:00Z', 'leadReference': null, 'quoteWaiting': true, 'tracking': null, 'canCancel': true, 'canReply': false, 'files': [], 'timeline': [],
      'freightQuotes': [{'id': 'F1', 'label': 'SH-2611-0001-F1', 'version': 1, 'amount': 41500, 'currency': 'INR', 'mode': 'SEA', 'incoterm': null, 'transit': '25 days', 'validUntil': null,
        'note': null, 'status': 'SENT', 'createdAt': '2026-11-03T05:30:00Z', 'decidedAt': null, 'canDecide': true}],
    };

const premiumFee999 = {'currency': 'INR', 'from': 999, 'sourcingFee': 0, 'expressSurcharge': 0, 'gstPct': 0, 'total': 999, 'categories': []};
const premiumInfo = {'enabled': true, 'comingSoon': false, 'billingMode': 'paid', 'promo': null, 'paymentMode': 'test', 'pitch': null, 'registration': false, 'banners': [], 'gateway': 'razorpay', 'paymentsOpeningSoon': false,
  'fee': premiumFee999, 'services': {'FIND_SUPPLIER': {'key': 'FIND_SUPPLIER', 'title': 'Find a supplier', 'slug': 'find-supplier', 'enabled': false, 'comingSoon': false, 'retired': true, 'billingMode': 'free', 'requestedBillingMode': 'free', 'promo': null, 'paymentMode': null, 'pitch': null, 'fee': null}, 'SOURCE_PRODUCT': {'key': 'SOURCE_PRODUCT', 'title': 'Source a product', 'slug': 'source-a-product', 'enabled': true, 'comingSoon': false, 'billingMode': 'paid', 'requestedBillingMode': 'paid', 'promo': null, 'paymentMode': 'test', 'pitch': null, 'fee': premiumFee999, 'gateway': 'razorpay'}}};
const premiumInfoFree = {'enabled': true, 'comingSoon': false, 'billingMode': 'free', 'promo': 'Payments opening soon — this request is free for now', 'paymentMode': null, 'pitch': null, 'registration': false, 'banners': [], 'fee': premiumFee999, 'gateway': 'razorpay', 'paymentsOpeningSoon': true,
  'services': {
    'FIND_SUPPLIER': {'key': 'FIND_SUPPLIER', 'title': 'Find a supplier', 'slug': 'find-supplier', 'enabled': false, 'comingSoon': false, 'retired': true, 'billingMode': 'free', 'requestedBillingMode': 'free', 'promo': null, 'paymentMode': null, 'pitch': null, 'fee': null},
    'SOURCE_PRODUCT': {'key': 'SOURCE_PRODUCT', 'title': 'Source a product', 'slug': 'source-a-product', 'enabled': true, 'comingSoon': false, 'billingMode': 'free', 'requestedBillingMode': 'paid', 'promo': 'Payments opening soon — this request is free for now', 'paymentMode': null, 'pitch': null, 'fee': premiumFee999, 'paymentsOpeningSoon': true},
  }};
const premiumPrice = {'versionId': 1, 'currency': 'INR', 'libraryFee': 999, 'sourcingFee': 0, 'express': 0, 'amount': 999, 'gstPct': 0, 'gst': 0, 'total': 999, 'category': null, 'urgency': 'STANDARD',
  'topUpIfNewSourcing': {'amount': 0, 'gst': 0, 'total': 0}};
const premiumPriceFree = {'versionId': 0, 'currency': 'INR', 'libraryFee': 0, 'sourcingFee': 0, 'express': 0, 'amount': 0, 'gstPct': 0, 'gst': 0, 'total': 0, 'category': null, 'urgency': 'STANDARD',
  'topUpIfNewSourcing': {'amount': 0, 'gst': 0, 'total': 0}};
