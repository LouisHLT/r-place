# Frontend image (ADR-0024): the Vite build served by nginx on Cloud Run.
#
# The build configuration (VITE_*) is read from .env.production in the build context. The
# frontend-deploy workflow writes it from the serverless Terraform outputs before `docker build`.
# Local try: docker build -t frontend app/frontend && docker run -p 8080:8080 frontend

FROM node:22-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
RUN npm run build

FROM nginxinc/nginx-unprivileged:1.27-alpine
# Listens on 8080 (Cloud Run's default $PORT) as a non-root user.
COPY nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /app/dist /usr/share/nginx/html
EXPOSE 8080
