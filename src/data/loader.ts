// public/data 의 데이터 파일을 내려받아 디코딩한다. 진행률을 콜백으로 알린다.

import { decodePack } from './pack.ts';
import {
  DATA_FILES,
  FORMAT_VERSION,
  type BuildingsArrays,
  type BuildingsMeta,
  type HistoryFile,
  type NetworkArrays,
  type NetworkMeta,
  type TreesArrays,
  type TreesMeta,
  type WorldArrays,
  type WorldMeta,
} from './format.ts';

export interface LoadedData {
  world: { meta: WorldMeta; a: WorldArrays };
  buildings: { meta: BuildingsMeta; a: BuildingsArrays };
  trees: { meta: TreesMeta; a: TreesArrays };
  network: { meta: NetworkMeta; a: NetworkArrays };
  history: HistoryFile;
}

export type LoadProgress = (loadedBytes: number, totalBytes: number, label: string) => void;

/** 데이터 파일별 SHA-256(16진수 소문자). 배포 빌드가 앱 번들에 넣는다(vite.config.ts `__GM_DATA_HASHES__`). */
export type DataHashes = Partial<Record<keyof typeof DATA_FILES, string>>;

async function fetchBytes(url: string, onChunk: (n: number) => void): Promise<Uint8Array> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url} 를 불러오지 못했습니다 (HTTP ${res.status})`);
  if (!res.body) return new Uint8Array(await res.arrayBuffer());
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    total += value.byteLength;
    onChunk(value.byteLength);
  }
  const out = new Uint8Array(total);
  let o = 0;
  for (const c of chunks) {
    out.set(c, o);
    o += c.byteLength;
  }
  return out;
}

const toHex = (buf: ArrayBuffer) => Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, '0')).join('');

// 받은 파일이 이 앱 빌드가 기대하는 바로 그 파일인지 확인한다. 배포 직후나 불안정한 연결에서 일부 파일만
// 이전 배포(서비스워커·HTTP 캐시)나 다음 배포(네트워크)로 섞여 들어오는 것을 막는다.
async function checkHash(label: string, bytes: Uint8Array, expected: string | undefined) {
  if (!expected) return;
  // crypto.subtle 은 보안 컨텍스트(HTTPS·localhost)에서만 있다. 그 밖(사설망 http 미리보기 등)에서는 검사를 건너뛴다.
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) return;
  const actual = toHex(await subtle.digest('SHA-256', bytes as Uint8Array<ArrayBuffer>));
  if (actual !== expected) {
    throw new Error(`${label} 데이터가 이 앱 버전과 맞지 않습니다(새 버전이 배포되는 중이거나 연결이 불안정해 이전 데이터가 섞였을 수 있습니다). 페이지를 새로고침하세요.`);
  }
}

function checkVersion(name: string, v: number) {
  if (v !== FORMAT_VERSION) throw new Error(`${name} 데이터 버전 ${v} 이 앱(${FORMAT_VERSION})과 다릅니다. 페이지를 새로고침하세요.`);
}

/**
 * baseUrl 예: import.meta.env.BASE_URL + 'data/'
 * hashes 를 주면 각 파일 URL 에 내용 해시(`?h=`)를 붙여 배포마다 다른 URL 로 받고(캐시가 다른 배포의 파일을 내주지 않게),
 * 받은 내용의 SHA-256 이 다르면 거부한다. 다섯 파일이 모두 같은 데이터 빌드에서 왔음을 보장한다.
 */
export async function loadData(baseUrl: string, onProgress?: LoadProgress, hashes: DataHashes = {}): Promise<LoadedData> {
  // 압축 크기를 모르므로 대략적인 예상치로 진행률을 계산하고, 실제 합계가 넘으면 늘린다.
  let expected = 12_000_000;
  let loaded = 0;
  const bump = (label: string) => (n: number) => {
    loaded += n;
    if (loaded > expected) expected = loaded * 1.1;
    onProgress?.(loaded, expected, label);
  };
  const get = async (key: keyof typeof DATA_FILES, label: string) => {
    const hash = hashes[key];
    const bytes = await fetchBytes(baseUrl + DATA_FILES[key] + (hash ? `?h=${hash.slice(0, 16)}` : ''), bump(label));
    await checkHash(label, bytes, hash);
    return bytes;
  };
  const [world, buildings, trees, network, history] = await Promise.all([
    get('world', '지형'),
    get('buildings', '건물'),
    get('trees', '나무'),
    get('network', '도로·노선'),
    get('history', '역사'),
  ]);
  onProgress?.(loaded, loaded, '압축 해제');

  const w = decodePack<WorldMeta>(world);
  checkVersion('world', w.meta.version);
  const b = decodePack<BuildingsMeta>(buildings);
  checkVersion('buildings', b.meta.version);
  const t = decodePack<TreesMeta>(trees);
  checkVersion('trees', t.meta.version);
  const n = decodePack<NetworkMeta>(network);
  checkVersion('network', n.meta.version);
  const h = JSON.parse(new TextDecoder().decode(history)) as HistoryFile;
  checkVersion('history', h.version);

  return {
    world: { meta: w.meta, a: w.arrays as unknown as WorldArrays },
    buildings: { meta: b.meta, a: b.arrays as unknown as BuildingsArrays },
    trees: { meta: t.meta, a: t.arrays as unknown as TreesArrays },
    network: { meta: n.meta, a: n.arrays as unknown as NetworkArrays },
    history: h,
  };
}
