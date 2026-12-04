import type { AppPlan, ProjectFile } from '../ai/types';

/** Whitelisted pub packages the AI may use. */
export const ALLOWED_DEPS: Record<string, string> = {
  provider: '^6.1.2',
  http: '^1.2.2',
  shared_preferences: '^2.3.2',
  intl: '^0.19.0',
  google_fonts: '^6.2.1',
  url_launcher: '^6.3.0',
  path_provider: '^2.1.4',
  sqflite: '^2.3.3',
  uuid: '^4.5.0',
  fl_chart: '^0.69.0',
  cached_network_image: '^3.4.1',
};

const RESERVED = new Set(['flutter', 'test', 'dart', 'main', 'app', 'assert', 'class', 'enum', 'new', 'null', 'this', 'true', 'false', 'var']);

export function sanitizePackageName(input: string): string {
  let n = input.toLowerCase().replace(/[^a-z0-9_]+/g, '_').replace(/_+/g, '_').replace(/^_+|_+$/g, '').slice(0, 40);
  if (!n) return `app_${Date.now().toString(36)}`;
  if (!/^[a-z]/.test(n)) n = `app_${n}`;
  if (RESERVED.has(n)) n = `${n}_app`;
  return n;
}

export function buildPubspec(plan: AppPlan, hasIcon = false): string {
  const names = [...new Set(['shared_preferences', ...plan.dependencies])];
  const deps = names.map((d) => `  ${d}: ${ALLOWED_DEPS[d]}`).join('\n');
  return `name: ${plan.packageName}
description: "AI generated Flutter app"
publish_to: "none"
version: 1.0.0+1

environment:
  sdk: ">=3.5.0 <4.0.0"

dependencies:
  flutter:
    sdk: flutter
  cupertino_icons: ^1.0.8
${deps}

dev_dependencies:
  flutter_lints: ^5.0.0${hasIcon ? '\n  flutter_launcher_icons: ^0.14.4' : ''}

flutter:
  uses-material-design: true${hasIcon ? '\n  assets:\n    - assets/' : ''}
${hasIcon ? '\nflutter_launcher_icons:\n  android: true\n  ios: false\n  image_path: "assets/icon.png"\n' : ''}`;
}

const GITIGNORE = `.dart_tool/
.packages
build/
.flutter-plugins
.flutter-plugins-dependencies
*.iml
.idea/
`;

// ------------------------------------------------------------------ fixed helper files
const CORE_THEME = `import 'package:flutter/material.dart';

class AppTheme {
  static ThemeData build(Color seed, {Brightness brightness = Brightness.light}) {
    final scheme = ColorScheme.fromSeed(seedColor: seed, brightness: brightness);
    return ThemeData(
      useMaterial3: true,
      colorScheme: scheme,
      scaffoldBackgroundColor: scheme.surface,
    );
  }
}

class AppRoot extends StatelessWidget {
  final String title;
  final Color seed;
  final bool rtl;
  final Widget home;

  const AppRoot({
    super.key,
    required this.title,
    required this.seed,
    required this.rtl,
    required this.home,
  });

  @override
  Widget build(BuildContext context) {
    return MaterialApp(
      title: title,
      debugShowCheckedModeBanner: false,
      theme: AppTheme.build(seed),
      darkTheme: AppTheme.build(seed, brightness: Brightness.dark),
      themeMode: ThemeMode.system,
      builder: (context, child) => Directionality(
        textDirection: rtl ? TextDirection.rtl : TextDirection.ltr,
        child: child ?? const SizedBox.shrink(),
      ),
      home: home,
    );
  }
}
`;

const CORE_WIDGETS = `import 'package:flutter/material.dart';

class EmptyState extends StatelessWidget {
  final IconData icon;
  final String title;
  final String? subtitle;

  const EmptyState({super.key, required this.icon, required this.title, this.subtitle});

  @override
  Widget build(BuildContext context) {
    final cs = Theme.of(context).colorScheme;
    final text = Theme.of(context).textTheme;
    return Center(
      child: Padding(
        padding: const EdgeInsets.all(32),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            Icon(icon, size: 72, color: cs.primary.withAlpha(150)),
            const SizedBox(height: 16),
            Text(title, textAlign: TextAlign.center, style: text.titleMedium),
            if (subtitle != null) ...[
              const SizedBox(height: 8),
              Text(
                subtitle!,
                textAlign: TextAlign.center,
                style: text.bodyMedium?.copyWith(color: cs.onSurfaceVariant),
              ),
            ],
          ],
        ),
      ),
    );
  }
}

class SectionCard extends StatelessWidget {
  final Widget child;
  final EdgeInsetsGeometry padding;
  final VoidCallback? onTap;

  const SectionCard({
    super.key,
    required this.child,
    this.padding = const EdgeInsets.all(16),
    this.onTap,
  });

  @override
  Widget build(BuildContext context) {
    final cs = Theme.of(context).colorScheme;
    return Card(
      elevation: 0,
      color: cs.surfaceContainerHighest,
      margin: const EdgeInsets.symmetric(vertical: 6, horizontal: 12),
      shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(16)),
      child: InkWell(
        borderRadius: BorderRadius.circular(16),
        onTap: onTap,
        child: Padding(padding: padding, child: child),
      ),
    );
  }
}

Future<bool> showConfirm(
  BuildContext context,
  String title,
  String message, {
  String yes = 'نعم',
  String no = 'إلغاء',
}) async {
  final result = await showDialog<bool>(
    context: context,
    builder: (c) => AlertDialog(
      title: Text(title),
      content: Text(message),
      actions: [
        TextButton(onPressed: () => Navigator.pop(c, false), child: Text(no)),
        FilledButton(onPressed: () => Navigator.pop(c, true), child: Text(yes)),
      ],
    ),
  );
  return result ?? false;
}

void showSnack(BuildContext context, String text) {
  ScaffoldMessenger.of(context).showSnackBar(
    SnackBar(content: Text(text), behavior: SnackBarBehavior.floating),
  );
}
`;

const CORE_STORAGE = `import 'dart:convert';
import 'package:shared_preferences/shared_preferences.dart';

class Store {
  static Future<SharedPreferences> get _prefs => SharedPreferences.getInstance();

  static Future<List<Map<String, dynamic>>> getJsonList(String key) async {
    final raw = (await _prefs).getString(key);
    if (raw == null || raw.isEmpty) return [];
    try {
      final data = jsonDecode(raw);
      if (data is List) {
        return data.whereType<Map>().map((e) => Map<String, dynamic>.from(e)).toList();
      }
    } catch (_) {}
    return [];
  }

  static Future<void> setJsonList(String key, List<Map<String, dynamic>> list) async {
    await (await _prefs).setString(key, jsonEncode(list));
  }

  static Future<String?> getString(String key) async => (await _prefs).getString(key);

  static Future<void> setString(String key, String value) async {
    await (await _prefs).setString(key, value);
  }

  static Future<int> getInt(String key, [int def = 0]) async => (await _prefs).getInt(key) ?? def;

  static Future<void> setInt(String key, int value) async {
    await (await _prefs).setInt(key, value);
  }

  static Future<bool> getBool(String key, [bool def = false]) async => (await _prefs).getBool(key) ?? def;

  static Future<void> setBool(String key, bool value) async {
    await (await _prefs).setBool(key, value);
  }
}
`;

const CORE_FILES: ProjectFile[] = [
  { path: 'lib/core/theme.dart', content: CORE_THEME },
  { path: 'lib/core/widgets.dart', content: CORE_WIDGETS },
  { path: 'lib/core/storage.dart', content: CORE_STORAGE },
];
const CORE_PATHS = new Set(CORE_FILES.map((f) => f.path));
export const isCorePath = (p: string) => CORE_PATHS.has(p);

/** Validates AI-produced files: only lib/*.dart, safe paths, bounded size, never the fixed helpers. */
export function cleanFiles(files: ProjectFile[]): ProjectFile[] {
  const seen = new Map<string, ProjectFile>();
  for (const f of files) {
    if (!f || typeof f.path !== 'string' || typeof f.content !== 'string') continue;
    const path = f.path.replace(/\\/g, '/').replace(/^\.?\//, '');
    if (!path.startsWith('lib/') || !path.endsWith('.dart') || path.includes('..') || isCorePath(path)) continue;
    if (!f.content.trim() || f.content.length > 90_000) continue;
    seen.set(path, { path, content: f.content });
  }
  return [...seen.values()].slice(0, 14);
}

/** Generated lib files + fixed scaffolding (pubspec, helpers, app name, optional icon). */
export function assembleProject(plan: AppPlan, generated: ProjectFile[], icon?: ProjectFile): ProjectFile[] {
  return [
    { path: 'pubspec.yaml', content: buildPubspec(plan, !!icon) },
    { path: '.gitignore', content: GITIGNORE },
    { path: 'app_name.txt', content: plan.appName },
    ...CORE_FILES,
    ...generated,
    ...(icon ? [icon] : []),
  ];
}

/** Merge fixed files over existing ones (by path). */
export function mergeFiles(current: ProjectFile[], changed: ProjectFile[]): ProjectFile[] {
  const map = new Map(current.map((f) => [f.path, f]));
  for (const f of changed) map.set(f.path, f);
  return [...map.values()];
}

/** Puts project files under projects/<buildId>/ inside the build repo. */
export const repoFiles = (buildId: string, files: ProjectFile[]): ProjectFile[] =>
  files.map((f) => ({ ...f, path: `projects/${buildId}/${f.path}` }));
