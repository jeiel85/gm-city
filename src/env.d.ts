// vite.config.ts 의 define 으로 빌드 때 채워지는 전역 상수.

/** public/data 파일별 SHA-256(16진수). src/data/loader.ts 의 DataHashes. */
declare const __GM_DATA_HASHES__: Partial<Record<'world' | 'buildings' | 'trees' | 'network' | 'history', string>>;
