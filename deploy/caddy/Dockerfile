# Caddy con módulos de DNS para sacar un certificado de Let's Encrypt validando por DNS:
# no hace falta abrir el servidor a internet ni usar el puerto 80.
#   - cloudflare: el DNS del dominio está en Cloudflare.
#   - acmedns: el DNS está en otro lado (p. ej. un cPanel) y sólo se delega
#     _acme-challenge con un CNAME a un servidor acme-dns.
# Lo construye deploy/dominio.sh; sin dominio se usa la imagen normal caddy:2.
FROM caddy:2-builder AS builder
RUN xcaddy build \
    --with github.com/caddy-dns/cloudflare \
    --with github.com/caddy-dns/acmedns

FROM caddy:2
COPY --from=builder /usr/bin/caddy /usr/bin/caddy
