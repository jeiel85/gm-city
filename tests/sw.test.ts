// public/sw.js 를 가짜 CacheStorage·fetch 와 함께 vm 에서 돌려 data/ 캐시 규칙을 확인한다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const ORIGIN = 'https://example.test';
const SCOPE = ORIGIN + '/gm-city/';

type Listener = (event: unknown) => void;

function createSw() {
  const stores = new Map<string, Map<string, Response>>();
  const listeners = new Map<string, Listener>();
  const network = { online: true, body: (url: string) => `net:${url}` };

  const openCache = (name: string) => {
    if (!stores.has(name)) stores.set(name, new Map());
    const store = stores.get(name)!;
    const key = (r: Request | string) => (typeof r === 'string' ? new URL(r, SCOPE).href : r.url);
    return {
      put: async (r: Request | string, res: Response) => { store.set(key(r), res); },
      match: async (r: Request | string, opts?: { ignoreSearch?: boolean }) => {
        const want = new URL(key(r));
        for (const [url, res] of store) {
          const u = new URL(url);
          if (opts?.ignoreSearch ? u.origin + u.pathname === want.origin + want.pathname : url === want.href) return res.clone();
        }
        return undefined;
      },
      keys: async () => [...store.keys()].map((url) => new Request(url)),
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
    return new Response(network.body(url));
  };
  const self = {
    location: new URL(SCOPE + 'sw.js'),
    addEventListener: (type: string, fn: Listener) => listeners.set(type, fn),
    skipWaiting: async () => {},
    clients: { claim: async () => {} },
  };
  vm.runInNewContext(readFileSync(new URL('../public/sw.js', import.meta.url), 'utf8'), {
    self, caches, fetch: fetchFn, URL, Response, Request, Promise, Set, Array,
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

test('sw: data/ 새 버전을 캐시하면 같은 파일의 다른 버전은 지운다', async () => {
  const sw = createSw();
  await sw.request('data/world.gmc?h=aaaa');
  await sw.request('data/trees.gmc?h=aaaa');
  await sw.request('data/world.gmc?h=bbbb');
  assert.deepEqual(sw.cachedUrls(), [SCOPE + 'data/trees.gmc?h=aaaa', SCOPE + 'data/world.gmc?h=bbbb']);
});

test('sw: 오프라인에서 data/ 는 같은 해시의 캐시만 쓰고 다른 배포의 파일로 대신하지 않는다', async () => {
  const sw = createSw();
  await sw.request('data/world.gmc?h=aaaa');
  sw.network.online = false;
  const same = await sw.request('data/world.gmc?h=aaaa');
  assert.equal(await same.text(), `net:${SCOPE}data/world.gmc?h=aaaa`);
  const other = await sw.request('data/world.gmc?h=bbbb');
  assert.equal(other.type, 'error', '다른 해시는 캐시로 대신하지 않고 실패');
});
