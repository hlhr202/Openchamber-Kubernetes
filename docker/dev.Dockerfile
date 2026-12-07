FROM --platform=linux/amd64 node:24.22.1-bookworm-slim@sha256:2dd9a4f758e173b65fee15388f7706af6fb01ef50cf7a2c0538711d67a6981ae

ENV HOME=/home/node \
    COREPACK_ENABLE_NETWORK=0 \
    PNPM_CONFIG_PM_ON_FAIL=error \
    PNPM_CONFIG_RUNTIME_ON_FAIL=error
RUN npm install --global --ignore-scripts --no-audit --no-fund pnpm@12.15.0 \
    && node /usr/local/lib/node_modules/pnpm/install.js \
    && mkdir -p /workspace/node_modules /pnpm/store /home/node/.cache \
    && chown -R node:node /workspace /pnpm /home/node
USER node
WORKDIR /workspace
CMD ["node", "--version"]
