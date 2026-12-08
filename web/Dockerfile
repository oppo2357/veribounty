# Multi-stage Dockerfile for Google Cloud Run (Node 22, zero runtime deps)
FROM node:22-alpine AS builder
WORKDIR /app

COPY package.json tsconfig.json ./
RUN npm install --no-audit --no-fund

COPY src ./src
RUN npx tsc -p tsconfig.json

FROM node:22-alpine AS runner
WORKDIR /app
ENV NODE_ENV=production
ENV PORT=8080
ENV GNO_RPC_URL=https://rpc.onyx.testnets.gno.land
ENV GNO_CHAIN_ID=onyx-1
ENV VERIBOUNTY_REALM_PATH=gno.land/r/g18clx9a5002c0mzcncvhyqqzejs47wwct3jxd0p/veribounty

COPY package.json ./
COPY --from=builder /app/dist/src ./dist/src
COPY public ./public

USER node
EXPOSE 8080

CMD ["node", "dist/src/index.js"]
