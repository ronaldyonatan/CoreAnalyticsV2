# ==========================================
# Stage 1 - Build React / Vite
# ==========================================
FROM node:22-alpine AS builder

WORKDIR /app

COPY package*.json ./

RUN if [ -f package-lock.json ]; then \
      npm ci; \
    else \
      npm install; \
    fi

COPY . .

ARG APP_VERSION
ARG STUDIO_PROVIDER=beam
RUN if [ -n "$APP_VERSION" ]; then node scripts/check-release-version.mjs "$APP_VERSION"; fi \
    && case "$STUDIO_PROVIDER" in \
      postgres) export VITE_STUDIO_PROVIDER=postgres \
        VITE_STUDIO_NATIVE_CONNECTIONS_TRIAL=YES_LOCAL_ONLY \
        VITE_STUDIO_NATIVE_PIPELINE_DRAFTS=YES_LOCAL_ONLY \
        VITE_STUDIO_NATIVE_PIPELINE_RUNTIME=YES_LOCAL_ONLY \
        VITE_STUDIO_NATIVE_PIPELINE_DIRECT=YES_LOCAL_ONLY \
        VITE_STUDIO_NATIVE_SCHEDULER=YES_LOCAL_ONLY \
        VITE_STUDIO_NATIVE_CHARTS=YES_LOCAL_ONLY \
        VITE_STUDIO_NATIVE_DASHBOARD_DRAFTS=YES_LOCAL_ONLY ;; \
      beam) ;; \
      *) echo "Invalid STUDIO_PROVIDER" >&2; exit 2 ;; \
    esac \
    && npm run build


# ==========================================
# Stage 2 - Nginx
# ==========================================
FROM nginx:1.27-alpine

RUN rm /etc/nginx/conf.d/default.conf

COPY nginx.conf /etc/nginx/conf.d/default.conf

COPY --from=builder /app/dist /usr/share/nginx/html

EXPOSE 80

CMD ["nginx", "-g", "daemon off;"]
