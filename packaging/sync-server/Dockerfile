# Tessella sync server. Build from the repository root:
#   docker build -f packaging/sync-server/Dockerfile -t tessella-sync-server .
FROM rust:1-slim-trixie AS build
WORKDIR /src
COPY . .
# Behind a TLS-inspecting proxy, pass its CA with --secret id=cacert,src=ca.crt
# and the proxy with --build-arg https_proxy=...
RUN --mount=type=secret,id=cacert,required=false \
    if [ -f /run/secrets/cacert ]; then export CARGO_HTTP_CAINFO=/run/secrets/cacert; fi; \
    cargo build --release --locked -p tessella-sync --bin tessella-sync-server \
 && strip target/release/tessella-sync-server

FROM debian:trixie-slim
RUN useradd --system --uid 10001 --home-dir /var/lib/tessella-sync --create-home tessella
COPY --from=build /src/target/release/tessella-sync-server /usr/bin/tessella-sync-server
USER tessella
VOLUME /var/lib/tessella-sync
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s CMD ["tessella-sync-server", "--ping", "--listen", "0.0.0.0:8080"]
ENTRYPOINT ["tessella-sync-server", "--data", "/var/lib/tessella-sync", "--listen", "0.0.0.0:8080"]
