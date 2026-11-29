import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { extname, join, relative, sep } from 'node:path';

/** 아이콘으로 받는 이미지 확장자 → Content-Type */
export const ICON_TYPES: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
};

/** 아이콘 이미지 최대 크기 (바이트). iOS 1024 아이콘도 들어가게 2MB */
export const MAX_ICON_BYTES = 2 * 1024 * 1024;

/**
 * 저장소에서 아이콘을 알아보는 규칙 하나 (전략).
 * 새 프레임워크의 아이콘 위치를 더하려면 ICON_RULES에 규칙만 더한다.
 */
export interface IconRule {
  /** 화면에 보일 종류 이름 (예: iOS 앱 아이콘) */
  label: string;
  /** 작을수록 먼저 고른다 */
  rank: number;
  /**
   * 이 규칙에 맞는 파일인지
   * @param rel 저장소 기준 상대 경로 (구분자는 /)
   * @param name 파일 이름 (소문자)
   */
  match(rel: string, name: string): boolean;
}

const png = (name: string) => name.endsWith('.png');

/** 앞에 있을수록 앱을 잘 나타내는 아이콘이다. 스토어·앱 아이콘 → 웹 아이콘 → 안드로이드 런처 순 */
export const ICON_RULES: IconRule[] = [
  // 다크·틴트 변형(iOS 18)은 빼고 기본 아이콘만
  { label: 'iOS 앱 아이콘', rank: 10, match: (rel, name) => rel.includes('AppIcon.appiconset/') && png(name) && name.includes('1024') && !/dark|tinted/.test(name) },
  { label: '스토어 아이콘', rank: 20, match: (rel, name) => png(name) && /(^|[_-])(icon|app_icon)[_-]?512/.test(name) },
  { label: '앱 아이콘', rank: 30, match: (rel, name) => png(name) && /^(app[_-]?icon|icon)([_-]?\d+)?\.png$/.test(name) && !/foreground|background|mono/.test(name) },
  { label: '웹 아이콘', rank: 40, match: (_rel, name) => /^apple-touch-icon.*\.png$/.test(name) || /^(icon|logo)\.svg$/.test(name) || /^favicon[_-]?(512|192|180)(x\d+)?\.png$/.test(name) },
  { label: '웹 아이콘', rank: 50, match: (_rel, name) => /^icon[_-]?(192|256|384)\.png$/.test(name) || name === 'favicon.svg' },
  { label: '안드로이드 아이콘', rank: 60, match: (rel, name) => rel.includes('mipmap-xxxhdpi/') && /^ic_launcher(_round)?\.png$/.test(name) },
  { label: '파비콘', rank: 70, match: (_rel, name) => /^favicon.*\.(png|ico)$/.test(name) },
];

/** 찾지 않는 폴더: 의존성·빌드 결과·worktree·브라우저 프로필(확장 프로그램 아이콘)·숨김 폴더 */
const SKIP_DIRS = new Set([
  'node_modules', 'build', 'dist', 'out', 'Pods', 'DerivedData', 'coverage', 'worktrees', 'ephemeral', 'vendor', 'target', 'tmp',
  'venv', 'site-packages', '__pycache__', 'profiles', 'Extensions',
]);

/**
 * 프레임워크가 새 프로젝트에 넣어 두는 기본 아이콘(md5). 앱 고유 아이콘이 아니라 후보에서 뺀다.
 * Flutter 3.x 템플릿(flutter_tools, flutter_template_images 5.0.0)의 iOS·macOS·안드로이드·웹 아이콘과 Expo 템플릿 아이콘.
 * 다른 버전의 템플릿 아이콘은 여기 없으니, 후보에 기본 아이콘이 보이면 md5를 더한다.
 */
const DEFAULT_ICON_MD5 = new Set([
  'c785f8932297af4acd5f5ccb7630f01c', // iOS Icon-App-1024x1024@1x.png
  'c9becc9105f8cabce934d20c7bfb6aac', // macOS app_icon_1024.png
  '57838d52c318faff743130c3fcfae0c6', // android mipmap-xxxhdpi/ic_launcher.png
  '96e752610906ba2a93c65f8abe1645f1', // web icons/Icon-512.png
  'ac9a721a12bbc803b44f645561ecb1e1', // web icons/Icon-192.png
  '301a7604d45b3e739efc881eb04896ea', // web icons/Icon-maskable-512.png
  'c457ef57daa1d16f64b27b786ec2ea3c', // web icons/Icon-maskable-192.png
  '5dcef449791fa27946b3d35ad8803796', // web favicon.png
  // Expo(create-expo-app) 템플릿의 assets/icon.png, assets/favicon.png
  'cb975bba2216ce10a60e6c0ffe9941a2',
  'd9f444efbdfbe7931aa93beada07318a',
  // Vite(create-vite) 템플릿의 public/favicon.svg (보라색 번개)
  '7e840862161341271697daa99a40d76b',
]);

/**
 * 프레임워크 기본 아이콘인지
 * @param file 절대 경로
 */
function isDefaultIcon(file: string): boolean {
  try {
    return DEFAULT_ICON_MD5.has(createHash('md5').update(readFileSync(file)).digest('hex'));
  } catch {
    return true; // 못 읽는 파일은 후보에서 뺀다
  }
}
/** 앱 폴더에서 이 깊이보다 아래는 보지 않는다 (ios/Runner/Assets.xcassets/AppIcon.appiconset이 4~6단계) */
const MAX_DEPTH = 8;
/** 저장소가 아주 커도 오래 걸리지 않게 보는 파일 수 상한 */
const MAX_FILES = 30_000;

export interface IconCandidate {
  /** 앱 폴더 기준 상대 경로 (구분자는 /) */
  path: string;
  label: string;
  rank: number;
  size: number;
}

/**
 * 앱 폴더에서 아이콘 후보를 찾는다. 좋은 것부터, 같은 종류면 큰 파일부터.
 * @param root 앱 폴더 (repo_path)
 * @param limit 돌려줄 후보 수
 */
export function findIconCandidates(root: string, limit = 8): IconCandidate[] {
  const found: IconCandidate[] = [];
  let seen = 0;
  const walk = (dir: string, depth: number) => {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (seen >= MAX_FILES) return;
      if (e.name.startsWith('.')) continue;
      const full = join(dir, e.name);
      if (e.isDirectory()) {
        if (depth < MAX_DEPTH && !SKIP_DIRS.has(e.name)) walk(full, depth + 1);
        continue;
      }
      if (!e.isFile()) continue; // 심볼릭 링크는 따라가지 않는다
      seen += 1;
      const name = e.name.toLowerCase();
      if (!ICON_TYPES[extname(name)]) continue;
      const rel = relative(root, full).split(sep).join('/');
      const rule = ICON_RULES.find((r) => r.match(rel, name));
      if (!rule) continue;
      let size = 0;
      try {
        size = statSync(full).size;
      } catch {
        continue;
      }
      if (size === 0 || size > MAX_ICON_BYTES || isDefaultIcon(full)) continue;
      found.push({ path: rel, label: rule.label, rank: rule.rank, size });
    }
  };
  walk(root, 0);
  // 같은 그림이 여러 곳에 복사돼 있으면(디자인 폴더와 앱 폴더 등) 앱 쪽을 먼저 보이게 design/을 뒤로 민다
  const designPenalty = (p: string) => (/(^|\/)design\//.test(p) ? 1 : 0);
  return found
    .sort((a, b) => a.rank - b.rank || designPenalty(a.path) - designPenalty(b.path) || b.size - a.size || a.path.length - b.path.length)
    .slice(0, limit);
}

/**
 * 파일 앞부분으로 정말 그 형식의 그림인지 본다. 확장자만 바꾼 다른 파일을 막는다.
 * @param body 파일 내용
 * @param ext 소문자 확장자 (.png 등)
 */
export function looksLikeImage(body: Buffer, ext: string): boolean {
  const head = body.subarray(0, 16);
  switch (ext) {
    case '.png':
      return head.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    case '.jpg':
    case '.jpeg':
      return head[0] === 0xff && head[1] === 0xd8;
    case '.gif':
      return head.subarray(0, 4).toString('latin1') === 'GIF8';
    case '.webp':
      return head.subarray(0, 4).toString('latin1') === 'RIFF' && head.subarray(8, 12).toString('latin1') === 'WEBP';
    case '.ico':
      return head[0] === 0 && head[1] === 0 && head[2] === 1 && head[3] === 0;
    case '.svg':
      return /<svg[\s>]/i.test(body.subarray(0, 4096).toString('utf8'));
    default:
      return false;
  }
}
