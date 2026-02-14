# Deploy no Vercel — Limitações e Setup

⚠️  **Aviso importante**: O Vercel é serverless e efêmero — funções são destruídas após execução. Isso é incompatível com `whatsapp-web.js` que precisa manter uma conexão persistente com o WhatsApp.

## Limitações conhecidas

1. **Cliente WhatsApp**: será destruído a cada requisição. Você precisará re-escanear o QR frequentemente.
2. **Sessão**: sem persistência garantida entre deploys.
3. **Chromium/Puppeteer**: pode não rodar bem em ambiente serverless do Vercel (tamanho, dependências, tempo limite).
4. **Socket.IO real-time**: limitado ou não suportado em funções serverless.

## Alternativa recomendada

Considere:
- Backend: Render, Railway, DigitalOcean App Platform (serviços que aceitam processos long-running).
- Frontend/Painel: Vercel (funciona perfeitamente).

## Se quiser insistir no Vercel

1. Fazer push do projeto para o GitHub:
```bash
git init
git add .
git commit -m "Initial commit"
git remote add origin https://github.com/seu-usuario/seu-repo.git
git branch -M main
git push -u origin main
```

2. No painel do Vercel (https://vercel.com):
   - New Project → selecionar repositório GitHub.
   - Framework detected: Other (pode deixar automático).
   - Root Directory: deixe vazio (root do repo).
   - Build Command: deixe vazio (Vercel vai usar o padrão ou `vercel.json`).
   - Deploy Environment Variables (se houver): adicione aqui.
   - Deploy.

3. Vercel vai:
   - Detectar `vercel.json`.
   - Criar funções serverless para cada rota.
   - Gerar URL pública: `https://seu-projeto.vercel.app`.

4. Testar: abrir `https://seu-projeto.vercel.app/painel` e verificar se conecta; escanear QR (saiba que não vai persistir entre requisições).

## Logs e debugging

- `vercel logs` (CLI) para ver logs de deploy.
- Painel do Vercel para ver erros de função.

## Próximos passos

Se o deploy no Vercel não funcionar bem (WhatsApp não conecta ou rapidamente se desconecta):
- Migre o backend para Render/Railway (que aceita processos long-running).
- Deixe o painel no Vercel apontando para a URL do backend.

Quer que eu crie um arquivo `api/whatsapp.js` (estrutura serverless) para tentar rodar funções isoladas no Vercel, ou prefere ir direto para Render?
