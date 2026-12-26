FROM node:22-slim
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
RUN npm run build
ENV PORT=8787
EXPOSE 8787
USER node
# Without DATABASE_URL the embedded database lives in memory-backed container storage and reseeds on each deploy.
ENV PGLITE_DIR=/tmp/pg
CMD ["npm", "start"]
