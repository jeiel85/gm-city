// public/sw.js 를 가짜 CacheStorage·fetch 와 함께 vm 에서 돌려 data/ 캐시 규칙을 확인한다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const ORIGIN = 'https://example.test';
const SCOPE = ORIGIN + '/gm-city/';

type Listener = (event: unknown) => void;

function createSw() {
  const stores = new Map<string, Map<string, Response>>();
  const listeners = new Map<string, Listener>();
  // 네트워크는 경로별 현재 배포의 내용을 준다(GitHub Pages 처럼 쿼리는 무시).
  const network = { online: true, files: new Map<string, string>() };

  const openCache = (name: string) => {
    if (!stores.has(name)) stores.set(name, new Map());
    const store = stores.get(name)!;
    const key = (r: Request | string) => (typeof r === 'string' ? new URL(r, SCOPE).href : r.url);
    return {
      // 실제 캐시처럼 put·keys 에 시간이 걸린다(교체가 겹치는 경우를 재현하려면 필요).
      put: async (r: Request | string, res: Response) => {
        const k = key(r);
        await new Promise((done) => setTimeout(done, 5));
        store.set(k, res);
      },
      match: async (r: Request | string, opts?: { ignoreSearch?: boolean }) => {
        const want = new URL(key(r));
        for (const [url, res] of store) {
          const u = new URL(url);
          if (opts?.ignoreSearch ? u.origin + u.pathname === want.origin + want.pathname : url === want.href) return res.clone();
        }
        return undefined;
      },
      keys: async () => {
        await new Promise((done) => setTimeout(done, 5));
        return [...store.keys()].map((url) => new Request(url));
      },
      delete: async (r: Request | string) => store.delete(key(r)),
      addAll: async () => {},
    };
  };
  const caches = {
    open: async (name: string) => openCache(name),
    keys: async () => [...stores.keys()],
    delete: async (name: string) => stores.delete(name),
    match: async (r: Request | string, opts?: { ignoreSearch?: boolean }) => {
      for (const name of stores.keys()) {
        const hit = await openCache(name).match(r, opts);
        if (hit) return hit;
      }
      return undefined;
    },
  };
  const fetchFn = async (input: Request | string) => {
    const url = typeof input === 'string' ? new URL(input, SCOPE).href : input.url;
    if (!network.online) throw new TypeError('Failed to fetch');
    return new Response(network.files.get(url) ?? network.files.get(new URL(url).pathname) ?? `asset:${url}`);
  };
  const self = {
    location: new URL(SCOPE + 'sw.js'),
    addEventListener: (type: string, fn: Listener) => listeners.set(type, fn),
    skipWaiting: async () => {},
    clients: { claim: async () => {} },
  };
  vm.runInNewContext(readFileSync(new URL('../public/sw.js', import.meta.url), 'utf8'), {
    self, caches, fetch: fetchFn, URL, Response, Request, Promise, Set, Array, Uint8Array, crypto: globalThis.crypto,
  });

  // fetch 이벤트를 흘려 보내고 응답과 waitUntil 작업이 끝나길 기다린다.
  async function request(path: string) {
    const waits: Promise<unknown>[] = [];
    let responded: Promise<Response> | undefined;
    listeners.get('fetch')!({
      request: new Request(SCOPE + path),
      respondWith: (p: Promise<Response>) => { responded = p; },
      waitUntil: (p: Promise<unknown>) => waits.push(p),
    });
    const res = await responded!;
    await Promise.all(waits);
    return res;
  }
  const cachedUrls = () => [...stores.values()].flatMap((s) => [...s.keys()]).sort();
  return { request, network, cachedUrls };
}

const h = (body: string) => createHash('sha256').update(body).digest('hex').slice(0, 16);
const deploy = (sw: ReturnType<typeof createSw>, world: string, trees = 'trees-A') => {
  sw.network.files.set('/gm-city/data/world.gmc', world);
  sw.network.files.set('/gm-city/data/trees.gmc', trees);
};

test('sw: data/ 새 버전을 캐시하면 같은 파일의 다른 버전은 지운다', async () => {
  const sw = createSw();
  deploy(sw, 'world-A');
  await sw.request(`data/world.gmc?h=${h('world-A')}`);
  await sw.request(`data/trees.gmc?h=${h('trees-A')}`);
  deploy(sw, 'world-B');
  await sw.request(`data/world.gmc?h=${h('world-B')}`);
  assert.deepEqual(sw.cachedUrls(), [SCOPE + `data/trees.gmc?h=${h('trees-A')}`, SCOPE + `data/world.gmc?h=${h('world-B')}`]);
});

test('sw: 같은 해시 URL 로 다른 배포의 내용이 오면 기존 캐시를 덮어쓰지 않는다', async () => {
  const sw = createSw();
  deploy(sw, 'world-A');
  await sw.request(`data/world.gmc?h=${h('world-A')}`);
  deploy(sw, 'world-B'); // 서버는 이미 B. 캐시된 A 앱이 A 해시로 요청하면 B 내용이 온다
  const res = await sw.request(`data/world.gmc?h=${h('world-A')}`);
  assert.equal(await res.text(), 'world-B', '응답은 그대로 넘기고 거부는 loader 가 한다');
  assert.deepEqual(sw.cachedUrls(), [SCOPE + `data/world.gmc?h=${h('world-A')}`]);
  sw.network.online = false;
  const offline = await sw.request(`data/world.gmc?h=${h('world-A')}`);
  assert.equal(await offline.text(), 'world-A', '오프라인에서는 올바른 A 스냅샷이 남아 있다');
});

test('sw: 오프라인에서 data/ 는 같은 해시의 캐시만 쓰고 다른 배포의 파일로 대신하지 않는다', async () => {
  const sw = createSw();
  deploy(sw, 'world-A');
  await sw.request(`data/world.gmc?h=${h('world-A')}`);
  sw.network.online = false;
  const same = await sw.request(`data/world.gmc?h=${h('world-A')}`);
  assert.equal(await same.text(), 'world-A');
  const other = await sw.request(`data/world.gmc?h=${h('world-B')}`);
  assert.equal(other.type, 'error', '다른 해시는 캐시로 대신하지 않고 실패');
});

test('sw: 해시 없는 data/ 요청은 캐시하지 않는다', async () => {
  const sw = createSw();
  deploy(sw, 'world-A');
  await sw.request('data/world.gmc');
  assert.deepEqual(sw.cachedUrls(), []);
});

test('sw: 같은 파일의 두 버전 교체가 겹쳐도 하나는 캐시에 남는다', async () => {
  const sw = createSw();
  deploy(sw, 'world-B');
  // 배포 전환 중: 이전 앱의 A 요청은 아직 A 내용을 받고, 새 앱은 B 를 받는다
  sw.network.files.set(SCOPE + `data/world.gmc?h=${h('world-A')}`, 'world-A');
  await Promise.all([sw.request(`data/world.gmc?h=${h('world-A')}`), sw.request(`data/world.gmc?h=${h('world-B')}`)]);
  assert.equal(sw.cachedUrls().length, 1, JSON.stringify(sw.cachedUrls()));
});
