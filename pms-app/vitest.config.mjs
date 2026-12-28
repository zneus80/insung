// 시험(vitest) 설정 — 앱 코드의 '@/…' 경로를 src 로 풀어 준다.
// 서버 경로(src/app/api/…)처럼 '@/lib/…' 를 쓰는 파일을 시험에서 그대로 불러오기 위해 둔다.
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: {
    alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) },
  },
});
