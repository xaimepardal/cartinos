FROM node:26-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
COPY packages/shared/package.json packages/shared/
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
RUN npm ci
COPY . .
RUN npm run build

# La API no tiene dependencias npm: solo necesita el código, shared y el build estático.
FROM node:26-slim
WORKDIR /app
ENV NODE_ENV=production PORT=3000 DATABASE_PATH=/data/cartinos.db STATIC_DIR=/app/apps/web/dist
COPY --from=build /app/package.json ./
COPY --from=build /app/packages/shared packages/shared
COPY --from=build /app/apps/api apps/api
COPY --from=build /app/apps/web/dist apps/web/dist
RUN mkdir -p node_modules/@cartinos /data \
 && ln -s ../../packages/shared node_modules/@cartinos/shared \
 && chown node:node /data
USER node
VOLUME /data
EXPOSE 3000
CMD ["node", "apps/api/src/main.ts"]
