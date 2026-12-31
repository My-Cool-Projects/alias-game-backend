# The backend. The same image runs the migrations and the command-line tools: see docker/README.md.

FROM node:24-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
# Without the scripts: "prepare" sets up the git hooks.
RUN npm ci --ignore-scripts
COPY nest-cli.json tsconfig.json tsconfig.build.json ./
COPY src ./src
RUN npm run build

FROM node:24-alpine AS dependencies
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts

FROM node:24-alpine
ENV NODE_ENV=production
WORKDIR /app
COPY package.json ./
COPY --from=dependencies /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
USER node
EXPOSE 3000
# Not through npm, which does not pass SIGTERM on: the app stops gracefully by it.
CMD ["node", "dist/main.js"]
