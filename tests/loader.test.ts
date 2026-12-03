import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { DATA_FILES } from '../src/data/format.ts';
import { loadData, type DataHashes } from '../src/data/loader.ts';

// public/data 의 실제 파일을 내주는 가짜 fetch. 요청 URL 을 기록하고, swap 에 든 파일은 다른 내용으로 바꿔 준다.
const files = new Map<string, Uint8Array>(
  Object.values(DATA_FILES).map((f) => [f, new Uint8Array(readFileSync(new URL(`../public/data/${f}`, import.meta.url)))]),
);
const hashes: DataHashes = Object.fromEntries(
  Object.entries(DATA_FILES).map(([k, f]) => [k, createHash('sha256').update(files.get(f)!).digest('hex')]),
);

async function withFetch<T>(swap: Record<string, Uint8Array>, run: (urls: string[]) => Promise<T>): Promise<T> {
  const urls: string[] = [];
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = String(input);
    urls.push(url);
    const name = new URL(url, 'http://x/').pathname.split('/').pop()!;
    const body = swap[name] ?? files.get(name);
    return body ? new Response(body as Uint8Array<ArrayBuffer>) : new Response('not found', { status: 404 });
  }) as typeof fetch;
  try {
    return await run(urls);
  } finally {
    globalThis.fetch = original;
  }
}

test('loadData: 해시를 주면 파일 URL 에 내용 해시를 붙이고, 같은 데이터 빌드면 통과', async () => {
  const data = await withFetch({}, async (urls) => {
    const d = await loadData('/gm-city/data/', undefined, hashes);
    for (const [key, file] of Object.entries(DATA_FILES)) {
      assert.ok(urls.includes(`/gm-city/data/${file}?h=${hashes[key as keyof typeof DATA_FILES]!.slice(0, 16)}`), file);
    }
    return d;
  });
  assert.ok(data.world.meta.width > 0);
  assert.ok(data.history.events.length > 0);
});

test('loadData: 한 파일이라도 다른 데이터 빌드의 것이면 거부한다', async () => {
  // history.json 만 다른 배포의 것(내용이 조금 다른 같은 형식)으로 섞여 들어온 경우
  const other = new TextEncoder().encode(new TextDecoder().decode(files.get(DATA_FILES.history)!).replace('"events"', ' "events"'));
  await withFetch({ [DATA_FILES.history]: other }, () =>
    assert.rejects(loadData('/gm-city/data/', undefined, hashes), /역사 데이터가 이 앱 버전과 맞지 않습니다/),
  );
});

test('loadData: 해시가 없으면(개발 서버) 쿼리 없이 받고 내용 검사를 하지 않는다', async () => {
  await withFetch({}, async (urls) => {
    await loadData('/data/', undefined);
    assert.deepEqual(urls.sort(), Object.values(DATA_FILES).map((f) => `/data/${f}`).sort());
  });
});
