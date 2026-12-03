import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { defineConfig } from 'vite';
import { DATA_FILES } from './src/data/format.ts';

// public/data 의 각 파일 SHA-256. 앱 번들에 넣어 loadData 가 같은 데이터 빌드의 파일만 받아들이게 한다
// (파일 URL 의 ?h= 와 내용 검사). 데이터가 바뀌면 번들 내용도 바뀌어 번들 파일 이름(해시)이 함께 바뀐다.
function dataHashes(): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, file] of Object.entries(DATA_FILES)) {
    out[key] = createHash('sha256').update(readFileSync(new URL(`./public/data/${file}`, import.meta.url))).digest('hex');
  }
  return out;
}

// GitHub Pages 프로젝트 사이트는 /<저장소명>/ 아래에서 서비스된다.
export default defineConfig({
  base: process.env.GM_CITY_BASE ?? '/gm-city/',
  worker: { format: 'es' },
  define: {
    __GM_DATA_HASHES__: JSON.stringify(dataHashes()),
  },
  build: {
    target: 'es2022',
    chunkSizeWarningLimit: 1500,
  },
});
