# The collector: Node 24 and this repo's files. There is nothing to install.
FROM node:24-alpine@sha256:deb5d6677935319519001805859a80efb24b45a7e9e291f574809f3b938eba6f
WORKDIR /app
COPY package.json ./
COPY src ./src
COPY migrations ./migrations
COPY scripts ./scripts
ENV NODE_ENV=production DB_PATH=/data/collector.db PORT=8080
EXPOSE 8080
# It starts as root only to own the volume at /data, then drops to the node user (src/server.js).
CMD ["node", "--disable-warning=ExperimentalWarning", "src/server.js"]
