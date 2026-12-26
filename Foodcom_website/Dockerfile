FROM node:24.11.1-bookworm-slim AS build
WORKDIR /app
ARG FOODCOM_SITE_TARGET=corporate
ARG FOODCOM_BUILD_MODE=baseline
ARG FOODCOM_CMS_INPUT=
ARG PUBLIC_CAREERS_PORTAL_URL
ENV PUBLIC_CAREERS_PORTAL_URL=${PUBLIC_CAREERS_PORTAL_URL}
ARG PUBLIC_WEBSITE_URL
ENV PUBLIC_WEBSITE_URL=${PUBLIC_WEBSITE_URL}
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY . .
RUN if [ "$FOODCOM_SITE_TARGET" = "careers-portal" ]; then \
      case "$PUBLIC_CAREERS_PORTAL_URL" in https://*) ;; *) exit 2 ;; esac; \
      if [ "$FOODCOM_BUILD_MODE" = "cms" ]; then \
        test -n "$FOODCOM_CMS_INPUT" && npm run build:careers-portal:cms -- --input "$FOODCOM_CMS_INPUT" --out phase5-careers-portal; \
      elif [ "$FOODCOM_BUILD_MODE" = "baseline" ]; then \
        npm run build:careers-portal -- --out phase5-careers-portal; \
      else exit 2; fi && \
      mkdir -p dist && cp -a phase5-careers-portal/. dist/; \
    elif [ "$FOODCOM_SITE_TARGET" = "corporate" ]; then npm run build; \
    else exit 2; fi
RUN find /app/dist -type d -exec chmod 755 {} + \
    && find /app/dist -type f -exec chmod 644 {} +

FROM ghcr.io/nginx/nginx-unprivileged:1.30.9-alpine AS careers-portal-runtime
COPY nginx.careers-portal.conf /etc/nginx/conf.d/default.conf
COPY --from=build /app/dist/ /usr/share/nginx/html/
EXPOSE 8080

FROM ghcr.io/nginx/nginx-unprivileged:1.30.9-alpine AS corporate-runtime
COPY nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /app/dist/ /usr/share/nginx/html/
EXPOSE 8080
