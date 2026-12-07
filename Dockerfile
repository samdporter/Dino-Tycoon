# Build the two portable services from the same repository.
FROM node:22-bookworm-slim AS simulation
WORKDIR /app
COPY --chown=node:node index.html live-park.html ./
COPY --chown=node:node src ./src
COPY --chown=node:node server ./server
COPY --chown=node:node supabase/functions/_shared ./supabase/functions/_shared
USER node
# Verify the headless engine can load its HTML script manifest and dependencies.
RUN node -e "require('./server/live/park.cjs')"
ENV HOST=0.0.0.0 PORT=8787
EXPOSE 8787
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s CMD node -e "fetch('http://127.0.0.1:8787/health').then(r=>{if(!r.ok)process.exit(1)}).catch(()=>process.exit(1))"
CMD ["node", "server/live/http.cjs"]

FROM nginx:alpine AS frontend
COPY deploy/nginx.conf /etc/nginx/conf.d/default.conf
COPY index.html zoo.html live.html live-park.html /usr/share/nginx/html/
COPY src /usr/share/nginx/html/src
COPY assets /usr/share/nginx/html/assets
COPY styles /usr/share/nginx/html/styles
COPY vendor /usr/share/nginx/html/vendor
RUN mv /usr/share/nginx/html/src/live/config.mjs /usr/share/nginx/html/src/live/default-config.mjs
COPY deploy/live-config.mjs /usr/share/nginx/html/src/live/config.mjs
