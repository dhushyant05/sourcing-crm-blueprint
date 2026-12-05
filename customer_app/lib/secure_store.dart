import 'package:flutter_secure_storage/flutter_secure_storage.dart';

import 'api.dart';

/// Android Keystore-backed storage, private to this app's package (in.sourceeasy.customer).
class SecureKeyValue implements KeyValue {
  const SecureKeyValue([this._s = const FlutterSecureStorage()]);
  final FlutterSecureStorage _s;
  @override
  Future<String?> read(String key) => _s.read(key: key);
  @override
  Future<void> write(String key, String value) => _s.write(key: key, value: value);
  @override
  Future<void> delete(String key) => _s.delete(key: key);
}
