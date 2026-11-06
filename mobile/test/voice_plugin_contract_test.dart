import 'dart:convert';
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';

// Changing this requires reviewing upstream registration and fallback behavior,
// not just updating the dependency constraint until the test turns green.
const _reviewedVersion = '7.5.0';
const _review =
    'Speech plugin privacy contract changed. Manually review the '
    'Android registration lifecycle and on-device override before upgrading.';

Directory _packageRoot(String name) {
  final configFile = File('.dart_tool/package_config.json').absolute;
  final config =
      jsonDecode(configFile.readAsStringSync()) as Map<String, dynamic>;
  final package = (config['packages'] as List)
      .cast<Map<String, dynamic>>()
      .singleWhere((entry) => entry['name'] == name);
  return Directory.fromUri(
    configFile.uri.resolve(package['rootUri'] as String),
  );
}

void main() {
  test(
    'reviewed speech plugin version and native channel override stay aligned',
    () {
      final constraint = RegExp(
        r'^  speech_to_text:\s*([^\r\n]+)',
        multiLine: true,
      ).firstMatch(File('pubspec.yaml').readAsStringSync())?.group(1)?.trim();
      expect(constraint, _reviewedVersion, reason: _review);

      final plugin = _packageRoot('speech_to_text');
      final resolvedVersion = RegExp(r'^version:\s*([^\r\n]+)', multiLine: true)
          .firstMatch(File('${plugin.path}/pubspec.yaml').readAsStringSync())
          ?.group(1)
          ?.trim();
      expect(resolvedVersion, _reviewedVersion, reason: _review);

      final upstream = File(
        '${plugin.path}/android/src/main/kotlin/'
        'com/csdcorp/speech_to_text/SpeechToTextPlugin.kt',
      ).readAsStringSync();
      final upstreamChannel = RegExp(
        r'const val pluginChannelName\s*=\s*"([^"]+)"',
      ).firstMatch(upstream)?.group(1);
      expect(upstreamChannel, isNotNull, reason: _review);
      expect(
        upstream,
        contains('MethodChannel(messenger, pluginChannelName)'),
        reason: _review,
      );
      final registration = upstream.indexOf(
        'channel?.setMethodCallHandler(this)',
      );
      final engineRegistration = upstream.indexOf(
        'private fun onAttachedToEngine(',
      );
      expect(engineRegistration, greaterThanOrEqualTo(0), reason: _review);
      expect(registration, greaterThan(engineRegistration), reason: _review);
      expect(
        registration,
        lessThan(upstream.indexOf('override fun onDetachedFromEngine(')),
        reason: _review,
      );
      expect(
        RegExp(r'setMethodCallHandler\(this\)').allMatches(upstream),
        hasLength(1),
        reason: _review,
      );

      const native = 'android/app/src/main/kotlin/dev/xuanwu/xuanwu_mobile';
      final adapter = File('$native/OnDeviceSpeech.kt').readAsStringSync();
      final overrideChannel = RegExp(r'MethodChannel\(messenger,\s*"([^"]+)"\)')
          .firstMatch(adapter)
          ?.group(1);
      expect(overrideChannel, upstreamChannel, reason: _review);
      expect(
        adapter,
        contains('channel.setMethodCallHandler'),
        reason: _review,
      );

      // The platform-interface dependency can resolve independently of the plugin.
      final platform = _packageRoot('speech_to_text_platform_interface');
      final dartChannel = RegExp(r"MethodChannel\('([^']+)'\)")
          .firstMatch(
            File('${platform.path}/lib/method_channel_speech_to_text.dart')
                .readAsStringSync(),
          )
          ?.group(1);
      expect(dartChannel, upstreamChannel, reason: _review);

      final activity = File('$native/MainActivity.kt').readAsStringSync();
      final superRegistration = activity.indexOf(
        'super.configureFlutterEngine(flutterEngine)',
      );
      expect(superRegistration, greaterThanOrEqualTo(0), reason: _review);
      expect(
        activity.indexOf('speech = OnDeviceSpeech('),
        greaterThan(superRegistration),
        reason: _review,
      );
    },
  );
}
