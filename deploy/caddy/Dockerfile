# Caddy con el módulo de DNS de Cloudflare, para sacar un certificado de Let's Encrypt
# validando por DNS: no hace falta abrir el servidor a internet ni usar el puerto 80.
# Lo construye deploy/dominio.sh; sin dominio se usa la imagen normal caddy:2.
FROM caddy:2-builder AS builder
RUN xcaddy build --with github.com/caddy-dns/cloudflare

FROM caddy:2
COPY --from=builder /usr/bin/caddy /usr/bin/caddy
