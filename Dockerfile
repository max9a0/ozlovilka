FROM node:22-bookworm-slim

RUN apt-get update \
    && apt-get install -y --no-install-recommends python3 make g++ \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app/backend
COPY backend/package.json ./
RUN npm install --omit=dev

COPY backend/ ./
COPY index.html /app/index.html

ENV NODE_ENV=production
ENV HOST=0.0.0.0
ENV PORT=3000
ENV DATABASE_PATH=/data/ozlovilka.sqlite

RUN mkdir -p /data
EXPOSE 3000
CMD ["node", "server.js"]
