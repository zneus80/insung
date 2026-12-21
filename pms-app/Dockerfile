# ─────────────────────────────────────────────
# Stage 1: Build
# ─────────────────────────────────────────────
FROM node:22-alpine AS builder

WORKDIR /app

COPY package.json package-lock.json ./
# 엑셀 라이브러리(xlsx)는 npm 에 보안 수정본이 없어 제작사 배포본을 vendor/ 에 두고 설치한다
COPY vendor ./vendor
RUN npm ci

COPY . .

# standalone 빌드 → .next/standalone 디렉토리 생성
# NEXT_PUBLIC_* 환경변수는 .env.production 파일에서 자동으로 읽힘
RUN npm run build

# ─────────────────────────────────────────────
# Stage 2: Run (Node.js standalone server)
# ─────────────────────────────────────────────
FROM node:22-alpine AS runner

WORKDIR /app

ENV NODE_ENV=production

# standalone 서버 파일 복사
COPY --from=builder --chown=node:node /app/.next/standalone ./
# 정적 자산 복사 (.next/static → .next/static)
COPY --from=builder --chown=node:node /app/.next/static ./.next/static
# public 폴더 복사
COPY --from=builder --chown=node:node /app/public ./public

# Cloud Run은 PORT 환경변수로 포트를 주입함 (기본값 8080)
ENV PORT=8080
ENV HOSTNAME=0.0.0.0

EXPOSE 8080

# root 가 아닌 일반 사용자로 실행(컨테이너 탈취 시 피해 범위 축소). 캐시 폴더는 쓰기 가능하게 둔다.
RUN mkdir -p .next/cache && chown -R node:node .next
USER node

CMD ["node", "server.js"]
