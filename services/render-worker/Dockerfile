# Imagineer Labs — render worker image
#
# The render worker is a long-running, TRUSTED Node process that claims render
# jobs (and reference-video probes) via Supabase service-role RPCs, renders MP4s
# with ffmpeg and uploads them to the private `renders` bucket. It must run
# somewhere with ffmpeg and the service-role key — NOT inside the Vercel web app.
#
# Build (from the repo root; the root .dockerignore keeps node_modules/.git out):
#   docker build -f services/render-worker/Dockerfile -t imagineer-render-worker .
#
# Run:
#   docker run --env-file services/render-worker/.env imagineer-render-worker

FROM node:22-bookworm-slim

# ffmpeg (and ffprobe) for MP4 rendering and reference-video probing.
RUN apt-get update \
  && apt-get install -y --no-install-recommends ffmpeg ca-certificates \
  && rm -rf /var/lib/apt/lists/*

# pnpm, pinned via corepack.
RUN corepack enable && corepack prepare pnpm@10.28.0 --activate

WORKDIR /app

# The whole workspace is copied so pnpm's frozen lockfile can resolve every
# workspace package; only the render worker and its workspace dependencies are
# actually installed. `.dockerignore` keeps node_modules/.git out.
COPY . .

RUN pnpm install --frozen-lockfile --filter @imagineer/render-worker...

ENV NODE_ENV=production
WORKDIR /app/services/render-worker

# tsx runs the TypeScript entry directly (see the worker's `start` script).
CMD ["pnpm", "--filter", "@imagineer/render-worker", "start"]
