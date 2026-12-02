FROM node:22-alpine AS builder
WORKDIR /app
COPY control-plane/package*.json ./
RUN npm ci
COPY control-plane/tsconfig.json ./
COPY control-plane/src ./src
COPY control-plane/public ./public
RUN npm run build

FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production
COPY control-plane/package*.json ./
RUN npm ci --omit=dev
COPY --from=builder /app/dist ./dist
COPY --from=builder /app/public ./public
VOLUME ["/app/data"]
EXPOSE 3000
CMD ["node", "dist/server.js"]
