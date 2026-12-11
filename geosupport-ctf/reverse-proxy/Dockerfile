FROM nginx:1.27-alpine

# Install gettext for envsubst
RUN apk add --no-cache gettext

# Remove default config
RUN rm /etc/nginx/conf.d/default.conf

# Copy the template; the entrypoint substitutes WEB_UPSTREAM at startup
COPY nginx.conf.template /etc/nginx/nginx.conf.template

# Pre-create writable directories owned by nginx user
RUN mkdir -p \
    /var/cache/nginx/client_temp \
    /var/cache/nginx/proxy_temp \
    /var/cache/nginx/fastcgi_temp \
    /var/cache/nginx/uwsgi_temp \
    /var/cache/nginx/scgi_temp \
    /var/log/nginx \
  && chown -R nginx:nginx \
    /var/cache/nginx \
    /var/log/nginx \
    /etc/nginx

# nginx 1.27-alpine writes pid to /tmp/nginx.pid as configured
# Run as the nginx user
USER nginx

EXPOSE 8080

# Substitute WEB_UPSTREAM then start nginx
CMD ["/bin/sh", "-c", \
  "envsubst '${WEB_UPSTREAM}' < /etc/nginx/nginx.conf.template > /etc/nginx/nginx.conf && nginx -g 'daemon off;'"]
