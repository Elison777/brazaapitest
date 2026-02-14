# Deploy da Brazas API (recomendado: Render + Vercel para painel)

Este guia mostra como empacotar a API em Docker e fazer deploy no Render (Web Service). O painel/Front-end pode ficar hospedado no Vercel apontando para a URL do backend.

ATENÇÃO: a API usa `whatsapp-web.js` + Chromium e precisa de um processo persistente e armazenamento de sessão (LocalAuth). Não use Vercel para o backend — ele é serverless e efêmero.

Passos rápidos
1. Fazer push do repositório para o GitHub.
2. Criar conta no Render (https://render.com) — plano gratuito disponível para testes.
3. No Render: New -> Web Service -> Connect to GitHub repo -> Selecionar branch.
   - Build: Render vai usar o `Dockerfile` presente na raiz.
   - Environment: `Docker` (Render detecta automaticamente se `Dockerfile` existe).
4. Configurar variáveis de ambiente no painel do Render (se houver): `API_KEYS`, `TZ`, etc.
5. (Importante) Persistência de sessão: configure o "Persistent Disk" ou verifique o comportamento de armazenamento do serviço. Sem disco persistente, a pasta de sessão (`sessao-whatsapp*`) pode ser perdida entre reinícios.
6. Deploy e verificar logs no painel do Render.

Comandos locais (testes com Docker)
```bash
# a partir da raiz do projeto
docker build -t brazas-api .
docker run -p 3000:3000 --name brazas-test brazas-api
# abrir http://localhost:3000/painel (ou http://localhost:3000)
```

Notas e recomendações
- Se o `Dockerfile` falhar ao instalar `chromium` no ambiente do Render, você pode ajustar para instalar um Chromium compatível ou usar uma imagem base diferente. Em serviços gerenciados, verifique a documentação sobre dependências do sistema.
- Sessões: para evitar que o usuário precise escanear QR frequentemente, use armazenamento persistente ou sincronização de sessão (S3, volume, etc.).
- SSL/HTTPS: Render fornece HTTPS automaticamente para o serviço.
- Logs: use o painel do Render para visualizar stdout/stderr e detectar reinícios do puppeteer/whatsapp.

Se quiser, posso:
- Criar um `docker-compose.yml` para testes locais com volumes para `sessao-whatsapp`.
- Gerar um `render.yaml` para deploy automático no Render.
- Criar GitHub Actions para build e push automático (se desejar).

Quer que eu gere agora o `docker-compose.yml` com volume para sessões, e/ou um `render.yaml` para deploy automático no Render?   
