FROM node:24-bookworm-slim AS frontend
WORKDIR /src
COPY web/package*.json ./web/
COPY center/package*.json ./center/
RUN npm ci --prefix web --no-audit --no-fund && npm ci --prefix center --no-audit --no-fund
COPY web/ ./web/
COPY center/ ./center/
RUN npm run build --prefix center

FROM golang:1-bookworm AS builder
WORKDIR /src
COPY go.mod go.sum ./
RUN go mod download
COPY internal/auth/ ./internal/auth/
COPY internal/config/ ./internal/config/
COPY internal/machines/ ./internal/machines/
COPY center/main.go ./center/
COPY --from=frontend /src/center/dist ./center/dist
RUN CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o /out/center ./center
RUN install -d -m 0700 -o 65532 -g 65532 /out/data

FROM scratch
COPY --from=builder --chown=65532:65532 /out/ /
ENV CENTER_DATA_DIR=/data
USER 65532:65532
EXPOSE 9091
ENTRYPOINT ["/center"]
