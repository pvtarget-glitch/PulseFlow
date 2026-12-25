FROM node:22-bookworm-slim AS build
WORKDIR /app/apps/admin-ui
COPY apps/admin-ui/package*.json ./
RUN npm ci --ignore-scripts
COPY contracts/generated /app/contracts/generated
COPY apps/admin-ui ./
RUN npm run build
FROM nginx:stable-alpine
COPY apps/admin-ui/nginx.conf /etc/nginx/nginx.conf
COPY --from=build /app/apps/admin-ui/dist /usr/share/nginx/html/admin
USER 101:101
EXPOSE 8080
ENTRYPOINT ["nginx","-g","daemon off;"]
