// Writes the web server's settings (P0-13, SEC-B-10). The headers come straight
// from apps/web/security-headers.ts, the same list `vite preview` sends, so the
// two can't drift. Used while building the web image (docker/Dockerfile).
//   node scripts/web-server-config.mjs <file to write>
import { writeFileSync } from 'node:fs';
import { WEB_SECURITY_HEADERS } from '../apps/web/security-headers.ts';

export function webServerConfig(headers = WEB_SECURITY_HEADERS) {
  const lines = Object.entries(headers).map(([name, value]) => {
    // Anything else could end the quoted string or read a variable.
    if (!/^[A-Za-z-]+$/.test(name) || !/^[A-Za-z0-9 '=;:,()/.*_-]+$/.test(value)) {
      throw new Error(`Header ${name} can't be written safely`);
    }
    return `    add_header ${name} "${value}" always;`;
  });
  // nginx drops inherited headers from a block that adds its own, so every block
  // gets the whole list.
  const secure = lines.join('\n');

  const toApi = `    proxy_pass http://labflow_api;
    proxy_http_version 1.1;
    proxy_set_header Connection "";
    proxy_set_header Host $http_host;
    proxy_set_header X-Forwarded-For $remote_addr;
    proxy_set_header X-Forwarded-Host "";
    proxy_set_header X-Forwarded-Proto "";
    proxy_set_header X-Real-IP "";
    proxy_set_header Forwarded "";
    proxy_connect_timeout 5s;
    proxy_read_timeout 30s;`;

  return `# Made by scripts/web-server-config.mjs. Don't edit.
server_tokens off;
resolver \${NGINX_LOCAL_RESOLVERS} valid=10s;

upstream labflow_api {
  zone labflow_api 64k;
  server \${API_UPSTREAM} resolve;
  keepalive 16;
}

server {
  listen 8080;
  server_name _;
  root /usr/share/nginx/html;
  client_max_body_size 1m;

  # The API logs requests by route. Raw addresses are logged nowhere (REQ-NFR-14).
  access_log off;
  error_log /dev/stderr crit;

  location = /healthz {
${secure}
    default_type text/plain;
    return 200 "ok\\n";
  }

  # For the platform only (architecture/08 section 7).
  location = /api/v1/ready {
${secure}
    return 404;
  }

  # The API sets its own headers. What the caller claims about its address or
  # origin is replaced or dropped, never passed on.
  location /api/ {
${toApi}
  }

  # A 1 MB picture is bigger than that in base64: a signature, a logo or a
  # photo of a request form. Only there.
  location ~ ^/api/v1/labs/[0-9a-f-]+/(me/signature|settings/branding|visits/[0-9a-f-]+/request-form)$ {
    client_max_body_size 2m;
${toApi}
  }

  # Names carry a hash of the content, so they never change.
  location /assets/ {
${secure}
    add_header Cache-Control "public, max-age=31536000, immutable";
    gzip on;
    gzip_types text/css text/javascript application/javascript;
    try_files $uri =404;
  }

  location / {
${secure}
    add_header Cache-Control "no-cache" always;
    try_files $uri /index.html;
  }
}
`;
}

const target = process.argv[2];
if (target) writeFileSync(target, webServerConfig());
