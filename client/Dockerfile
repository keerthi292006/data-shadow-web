# Stage 1: Build static PWA bundle (uses checked-in Rust WASM module when rustc is absent)
FROM node:22-alpine AS build

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci

ARG VITE_API_BASE_URL=/api/v1
ARG VITE_POLICY_SIGNING_PUBLIC_KEY=""
ENV VITE_API_BASE_URL=${VITE_API_BASE_URL} \
    VITE_POLICY_SIGNING_PUBLIC_KEY=${VITE_POLICY_SIGNING_PUBLIC_KEY}

COPY index.html tsconfig.json vite.config.ts postcss.config.js ./
COPY public ./public
COPY scripts ./scripts
COPY src ./src

RUN npm run build

# Stage 2: Minimal Nginx static host.
# Mount ../deploy/nginx.conf -> /etc/nginx/conf.d/default.conf and TLS certs -> /etc/nginx/certs
# when terminating TLS 1.3 + proxying /api/ to api:8000, or copy /app/dist from Stage 1 to a CDN bucket.
FROM nginx:1.27-alpine AS runtime

COPY --from=build /app/dist /usr/share/nginx/html

EXPOSE 80 443
