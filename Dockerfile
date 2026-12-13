FROM node:22-slim
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev
COPY src ./src
COPY seed.sql ./
ENV PORT=8080
EXPOSE 8080
USER node
CMD ["node", "src/server.ts"]
