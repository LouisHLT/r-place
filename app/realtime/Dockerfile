# Realtime stream service (ADR-0024): Server-Sent Events on Cloud Run.
# Build: docker build -t realtime app/realtime

FROM node:22-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY tsconfig.json ./
COPY src ./src
RUN npm run build

FROM node:22-slim
ENV NODE_ENV=production
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY --from=build /app/dist ./dist
# Cloud Run sends traffic to $PORT (8080 by default).
ENV PORT=8080
EXPOSE 8080
USER node
CMD ["node", "dist/index.js"]
