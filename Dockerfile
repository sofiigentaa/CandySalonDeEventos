# Imagen para Coolify (o cualquier servidor con Docker).
# Etapa 1: compila el frontend (Vite) y el servidor (esbuild -> dist/server.cjs).
FROM node:22-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --include=dev
COPY . .
RUN npm run build

# Etapa 2: solo lo necesario para correr. dist/server.cjs usa los paquetes de
# node_modules (se compila con --packages=external), por eso se instalan los
# de producción.
FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production \
    PORT=3005
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY --from=build /app/dist ./dist
USER node
EXPOSE 3005
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3005)+'/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "dist/server.cjs"]
