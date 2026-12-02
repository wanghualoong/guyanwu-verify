FROM node:24-alpine

WORKDIR /app
COPY verify-app ./verify-app
COPY 校验初始版_作品层_md ./校验初始版_作品层_md

WORKDIR /app/verify-app
ENV PORT=8080

CMD ["node", "server.js"]
