# Central Vision — gateway nginx para Termux (sem root: portas altas, caminhos sob @DATA@).
# Gerado por deploy/termux/install.sh a partir deste modelo; reaproveita os cabeçalhos de segurança de deploy/nginx.
worker_processes 2;
pid @DATA@/run/nginx.pid;
error_log @DATA@/logs/nginx-error.log warn;

events {
  worker_connections 1024;
}

http {
  include @PREFIX@/etc/nginx/mime.types;
  default_type application/octet-stream;

  sendfile on;
  tcp_nopush on;
  server_tokens off;
  keepalive_timeout 65;

  client_body_temp_path @DATA@/run/tmp/client_body;
  proxy_temp_path @DATA@/run/tmp/proxy;
  fastcgi_temp_path @DATA@/run/tmp/fastcgi;
  uwsgi_temp_path @DATA@/run/tmp/uwsgi;
  scgi_temp_path @DATA@/run/tmp/scgi;

  # Registra o caminho sem a query string: tokens de stream trafegam em ?token= e não podem ser persistidos.
  log_format main '$remote_addr - [$time_local] "$request_method $uri $server_protocol" $status $body_bytes_sent "$http_user_agent" rt=$request_time';
  access_log stdout main;

  gzip on;
  gzip_types text/css application/javascript application/json image/svg+xml application/manifest+json;
  gzip_min_length 1024;

  map $http_upgrade $connection_upgrade {
    default upgrade;
    ''      close;
  }

  limit_req_zone $binary_remote_addr zone=login:10m rate=10r/m;

  upstream cv_api { server 127.0.0.1:@API_PORT@; keepalive 16; }

  server {
    listen @HTTP_PORT@;
    server_name _;
    location / {
      return 301 https://$host:@HTTPS_PORT@$request_uri;
    }
  }

  server {
    listen @HTTPS_PORT@ ssl;
    http2 on;
    server_name _;

    ssl_certificate @DATA@/certs/server.crt;
    ssl_certificate_key @DATA@/certs/server.key;
    ssl_protocols TLSv1.2 TLSv1.3;
    ssl_prefer_server_ciphers off;
    ssl_session_cache shared:SSL:10m;
    ssl_session_timeout 1d;

    client_max_body_size 25m;

    include @APP@/deploy/nginx/security-headers.conf;

    location = /api/auth/login {
      limit_req zone=login burst=5 nodelay;
      limit_req_status 429;
      include @APP@/deploy/termux/proxy-api.conf;
    }

    location /api/docs {
      include @APP@/deploy/nginx/security-headers-docs.conf;
      include @APP@/deploy/termux/proxy-api.conf;
    }

    location /api/realtime/ws {
      proxy_pass http://cv_api;
      proxy_http_version 1.1;
      proxy_set_header Host $http_host;
      proxy_set_header X-Forwarded-For $remote_addr;
      proxy_set_header X-Forwarded-Proto https;
      proxy_set_header Upgrade $http_upgrade;
      proxy_set_header Connection $connection_upgrade;
      proxy_read_timeout 1h;
    }

    location /api/ {
      include @APP@/deploy/termux/proxy-api.conf;
      proxy_buffering off;
      proxy_request_buffering off;
      proxy_read_timeout 1h;
    }

    # Endpoints internos (autorização do MediaMTX) só em loopback.
    location /internal/ {
      return 404;
    }

    # Sinalização WebRTC (WHEP) — a mídia flui direto na porta 8189.
    location /live/ {
      proxy_pass http://127.0.0.1:8889/;
      proxy_http_version 1.1;
      proxy_set_header Host $http_host;
      proxy_set_header X-Forwarded-Proto https;
      proxy_read_timeout 60s;
    }

    # Fallback HLS de baixa latência.
    location /hls/ {
      proxy_pass http://127.0.0.1:8888/;
      proxy_http_version 1.1;
      proxy_set_header Host $http_host;
      proxy_buffering off;
      proxy_read_timeout 60s;
    }

    root @APP@/apps/web/dist;

    location /assets/ {
      include @APP@/deploy/nginx/security-headers.conf;
      add_header Cache-Control "public, max-age=31536000, immutable" always;
      try_files $uri =404;
    }

    location = /sw.js {
      include @APP@/deploy/nginx/security-headers.conf;
      add_header Cache-Control "no-cache" always;
      try_files $uri =404;
    }

    location / {
      include @APP@/deploy/nginx/security-headers.conf;
      add_header Cache-Control "no-cache" always;
      try_files $uri $uri/ /index.html;
    }
  }
}
