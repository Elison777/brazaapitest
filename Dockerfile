FROM node:18-slim

# Instala dependências do sistema necessárias para Chromium/puppeteer
RUN apt-get update \
  && apt-get install -y --no-install-recommends \
    ca-certificates wget gnupg \
    fonts-liberation libappindicator3-1 libatk-bridge2.0-0 libgtk-3-0 libxss1 libasound2 libnss3 libx11-xcb1 libx11-6 libatk1.0-0 libxcomposite1 libxrandr2 libdrm2 libgbm1 chromium \
  && rm -rf /var/lib/apt/lists/*

ENV PUPPETEER_EXECUTABLE_PATH=/usr/bin/chromium
ENV NODE_ENV=production

WORKDIR /usr/src/app

# Copia package.json e instala somente dependências de produção
COPY package*.json ./
RUN npm ci --only=production

# Copia resto do projeto
COPY . .

EXPOSE 3000
CMD ["node","src/index.js"]
