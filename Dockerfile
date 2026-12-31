FROM node:24-bookworm-slim AS verify
WORKDIR /app
COPY package*.json ./
RUN npm ci --ignore-scripts
COPY tsconfig.json ./
COPY src ./src
COPY test ./test
USER node
CMD ["sh", "-c", "npm run check && npm test"]

FROM node:24-bookworm-slim AS app
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev --ignore-scripts
COPY src ./src
USER node
