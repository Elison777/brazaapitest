/**
 * API de WhatsApp - Node.js (sem Docker)
 * Tudo em português.
 */

require('dotenv').config();
const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const cors = require('cors');
const session = require('express-session');
const bcrypt = require('bcrypt');
const crypto = require('crypto');
const qrcode = require('qrcode');
const qrcodeTerminal = require('qrcode-terminal');
const { Client, LocalAuth, MessageMedia } = require('whatsapp-web.js');
const multer = require('multer');
const cron = require('node-cron');
const fs = require('fs');
const path = require('path');

const app = express();
const LOGINS_DIR = path.join(__dirname, '..', 'logins');
const API_KEYS_FILE = path.join(__dirname, '..', 'api-keys.json');
const server = http.createServer(app);
const io = new Server(server, { cors: { origin: '*' } });
// Servir arquivos estáticos (imagens, logo, etc.)
app.use('/public', express.static(path.join(__dirname, '..', 'public')));

// Rota utilitária para retornar um logo disponível sem provocar 404s no frontend.
app.get('/logo', (req, res) => {
  try {
    const publicDir = path.join(__dirname, '..', 'public');
    const candidatos = ['logo.png','logo.svg','logo.braza.api.png','logo.braza.png'];
    for (const c of candidatos) {
      const p = path.join(publicDir, c);
      if (fs.existsSync(p)) {
        return res.sendFile(p);
      }
    }
    // se não encontrou, devolve um 1x1 GIF transparente para evitar 404
    const gif = 'R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==';
    res.setHeader('Content-Type', 'image/gif');
    return res.send(Buffer.from(gif, 'base64'));
  } catch (e) {
    res.status(200).send(Buffer.from('R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==', 'base64'));
  }
});
// favicon fallback para evitar 404 no console
app.get('/favicon.ico', (req, res) => {
  try {
    const p = path.join(__dirname, '..', 'public', 'favicon.ico');
    if (fs.existsSync(p)) return res.sendFile(p);
  } catch (e) {}
  return res.status(204).end();
});
const PORTA = process.env.PORTA || 3000;
const CHAVE_API = process.env.CHAVE_API || '';

// Upload de arquivo em memória (para fotos e CSV)
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 * 1024 * 1024 } }); // 10 MB

// Histórico de envios (últimos 200)
const historico = [];
const LOG_MAX = 200;

// Logs da aplicação
const logs = [];
function addLog(tipo, msg) {
  const entry = { t: new Date().toISOString(), tipo, msg };
  logs.unshift(entry);
  if (logs.length > LOG_MAX) logs.pop();
  console.log('[' + tipo + ']', msg);
}

// Mensagens agendadas
const agendamentos = [];
const AGENDAMENTOS_FILE = path.join(__dirname, '..', 'agendamentos.json');
function salvarAgendamentos() {
  try {
    fs.writeFileSync(AGENDAMENTOS_FILE, JSON.stringify(agendamentos, null, 2), 'utf8');
  } catch (e) { addLog('erro', 'Falha ao salvar agendamentos: ' + e.message); }
}
function carregarAgendamentos() {
  try {
    if (fs.existsSync(AGENDAMENTOS_FILE)) {
      const data = JSON.parse(fs.readFileSync(AGENDAMENTOS_FILE, 'utf8'));
      agendamentos.length = 0;
      agendamentos.push(...data);
    }
  } catch (e) { addLog('erro', 'Falha ao carregar agendamentos'); }
}
carregarAgendamentos();

// Middleware: chave de API (opcional)
function verificarChave(req, res, next) {
  if (!CHAVE_API) return next();
  const key = req.headers['x-api-key'] || req.query.apikey || '';
  if (key === CHAVE_API) return next();
  return res.status(401).json({ erro: 'Chave de API inválida ou ausente.' });
}

// Middlewares
app.use(cors({ credentials: true, origin: true }));
app.use(express.json());
app.use(express.urlencoded({ extended: true }));
app.use(session({
  secret: process.env.SESSION_SECRET || 'brazas-api-secret-' + Date.now(),
  resave: false,
  saveUninitialized: false,
  cookie: { maxAge: 24 * 60 * 60 * 1000 }
}));

// Carrega credenciais da pasta logins
function carregarLogins() {
  const credenciais = [];
  try {
    if (!fs.existsSync(LOGINS_DIR)) return credenciais;
    const arquivos = fs.readdirSync(LOGINS_DIR);
    for (const arq of arquivos) {
      const caminho = path.join(LOGINS_DIR, arq);
      if (!fs.statSync(caminho).isFile()) continue;
      const conteudo = fs.readFileSync(caminho, 'utf8');
      let login = '', senha = '';
      conteudo.split(/\r?\n/).forEach(linha => {
        const m = linha.match(/Login\s*[-:]\s*(.+)/i);
        if (m) login = m[1].trim();
        const s = linha.match(/Senha\s*[-:]\s*(.+)/i);
        if (s) senha = s[1].trim();
      });
      if (login && senha) credenciais.push({ login: login.toLowerCase(), senha });
    }
  } catch (e) { addLog('erro', 'Erro ao carregar logins: ' + (e.message || e)); }
  return credenciais;
}

function validarLogin(login, senha) {
  const credenciais = carregarLogins();
  const l = (login || '').trim().toLowerCase();
  const s = (senha || '').trim();
  return credenciais.find(c => c.login === l && c.senha === s);
}

// API Keys por usuário
function carregarApiKeys() {
  try {
    if (fs.existsSync(API_KEYS_FILE)) {
      return JSON.parse(fs.readFileSync(API_KEYS_FILE, 'utf8'));
    }
  } catch (e) { addLog('erro', 'Erro ao carregar API keys: ' + (e.message || e)); }
  return {};
}

function salvarApiKeys(data) {
  try {
    fs.writeFileSync(API_KEYS_FILE, JSON.stringify(data, null, 2), 'utf8');
  } catch (e) { addLog('erro', 'Erro ao salvar API keys: ' + (e.message || e)); }
}

function gerarNovaApiKey() {
  return 'brz_' + crypto.randomBytes(24).toString('hex');
}

async function obterOuCriarApiKey(usuario) {
  const data = carregarApiKeys();
  if (data[usuario] && data[usuario].keyHash) {
    return { existe: true, prefixo: data[usuario].prefixo || 'brz_***' };
  }
  const key = gerarNovaApiKey();
  const keyHash = await bcrypt.hash(key, 10);
  data[usuario] = { keyHash, prefixo: key.substring(0, 12) + '...', createdAt: new Date().toISOString() };
  salvarApiKeys(data);
  return { existe: false, key };
}

async function regenerarApiKey(usuario) {
  const key = gerarNovaApiKey();
  const keyHash = await bcrypt.hash(key, 10);
  const data = carregarApiKeys();
  data[usuario] = { keyHash, prefixo: key.substring(0, 12) + '...', createdAt: new Date().toISOString() };
  salvarApiKeys(data);
  return key;
}

async function validarApiKey(key) {
  if (!key || typeof key !== 'string' || !key.startsWith('brz_')) return null;
  const data = carregarApiKeys();
  for (const [usuario, info] of Object.entries(data)) {
    if (info.keyHash && await bcrypt.compare(key, info.keyHash)) return usuario;
  }
  return null;
}

function requerLogin(req, res, next) {
  if (req.session && req.session.usuario) return next();
  if (req.xhr || (req.headers.accept && req.headers.accept.includes('application/json'))) {
    return res.status(401).json({ erro: 'Faça login para continuar.' });
  }
  return res.redirect('/login');
}

// Rotas públicas (sem login)
const ROTAS_PUBLICAS = ['/login', '/api/login', '/api/logout', '/api/verificar-sessao'];
const ROTAS_APENAS_SESSAO = ['/painel', '/qr-pagina']; // exigem login no navegador (não aceitam x-api-key)
app.use(async (req, res, next) => {
  if (ROTAS_PUBLICAS.includes(req.path)) return next();
  if (req.path.startsWith('/public/')) return next();
  if (req.path === '/' && req.method === 'GET') {
    if (req.session && req.session.usuario) return res.redirect('/painel');
    return res.redirect('/login');
  }
  let usuario = req.session && req.session.usuario;
  if (!usuario) {
    const apiKey = req.headers['x-api-key'] || req.query.apikey || '';
    if (apiKey) usuario = await validarApiKey(apiKey);
  }
  if (ROTAS_APENAS_SESSAO.includes(req.path.split('?')[0])) {
    if (!req.session || !req.session.usuario) {
      if (req.xhr || (req.headers.accept && req.headers.accept.includes('application/json'))) {
        return res.status(401).json({ erro: 'Faça login no navegador para acessar o painel.' });
      }
      return res.redirect('/login');
    }
    usuario = req.session.usuario;
  }
  if (!usuario) {
    if (req.xhr || (req.headers.accept && req.headers.accept.includes('application/json'))) {
      return res.status(401).json({ erro: 'Faça login ou envie header x-api-key válido.' });
    }
    return res.redirect('/login');
  }
  req.usuario = usuario;
  next();
});

// ----- Rotas de Login -----
app.get('/login', (req, res) => {
  if (req.session && req.session.usuario) return res.redirect('/painel');
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.send(`<!DOCTYPE html>
<html lang="pt-BR">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Login</title>
  <link href="https://fonts.googleapis.com/css2?family=Plus+Jakarta+Sans:wght@400;500;600;700&display=swap" rel="stylesheet">
  <style>
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body { font-family: 'Plus Jakarta Sans', sans-serif; min-height: 100vh; display: flex; align-items: center; justify-content: center; background: linear-gradient(135deg, #0d1117 0%, #161b22 100%); color: #fff; }
    .login-box { background: #202c33; padding: 2.5rem; border-radius: 16px; width: 100%; max-width: 380px; box-shadow: 0 8px 32px rgba(0,0,0,0.4); text-align: center; }
    .login-logo { max-width: 180px; height: auto; margin-bottom: 1rem; display: block; margin-left: auto; margin-right: auto; }
    .login-box p { color: #8696a0; font-size: 0.9rem; margin-bottom: 1.5rem; }
    label { display: block; font-weight: 600; margin-bottom: 0.4rem; font-size: 0.9rem; text-align: left; }
    input { width: 100%; padding: 0.85rem 1rem; border: 1px solid #2a3942; border-radius: 10px; font-size: 1rem; background: #111b21; color: #fff; margin-bottom: 1rem; font-family: inherit; }
    input:focus { outline: none; border-color: #00a884; box-shadow: 0 0 0 2px rgba(0,168,132,0.3); }
    button { width: 100%; padding: 0.9rem; background: linear-gradient(135deg, #00a884, #06cf9c); color: #fff; border: none; border-radius: 10px; font-size: 1rem; font-weight: 600; cursor: pointer; font-family: inherit; margin-top: 0.5rem; }
    button:hover { opacity: 0.95; transform: translateY(-1px); }
    #erro { background: #dc2626; color: #fff; padding: 0.75rem; border-radius: 8px; margin-bottom: 1rem; font-size: 0.9rem; display: none; text-align: left; }
    #videoTela { position: fixed; top: 0; left: 0; width: 100%; height: 100%; background: linear-gradient(135deg, #0d1117 0%, #161b22 100%); display: none; align-items: center; justify-content: center; z-index: 9999; }
    #videoTela.show { display: flex; }
    #videoTela video { max-width: 90%; max-height: 90%; border-radius: 12px; }
    #videoTela .btn-pular { position: absolute; bottom: 2rem; right: 2rem; padding: 0.6rem 1.2rem; background: rgba(0,168,132,0.9); color: #fff; border: none; border-radius: 8px; font-weight: 600; cursor: pointer; }
    #videoTela .btn-pular:hover { background: #00a884; }
  </style>
</head>
<body>
  <div id="videoTela">
    <video id="videoLogin" src="/public/Video%20Login/Video%20Login.mp4" autoplay playsinline></video>
    <button type="button" class="btn-pular" id="btnPularVideo">Pular</button>
  </div>
  <div class="login-box" id="loginBox">
    <img src="/logo" alt="Logo" class="login-logo" onerror="this.style.display='none'">
    <p>Entre com seu login e senha para acessar o painel.</p>
    <div id="erro"></div>
    <form id="formLogin" method="POST" action="/api/login">
      <label for="login">Login</label>
      <input type="text" id="login" name="login" placeholder="Seu login" required autofocus>
      <label for="senha">Senha</label>
      <input type="password" id="senha" name="senha" placeholder="Sua senha" required>
      <button type="submit">Entrar</button>
    </form>
  </div>
    <script>
    document.getElementById('formLogin').onsubmit = function(e) {
      e.preventDefault();
      var erro = document.getElementById('erro');
      erro.style.display = 'none';
      var login = document.getElementById('login').value;
      var senha = document.getElementById('senha').value;
      fetch('/api/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ login: login, senha: senha })
      }).then(function(r) { return r.json();       }).then(function(d) {
        if (d.sucesso) {
          document.getElementById('loginBox').style.display = 'none';
          var vt = document.getElementById('videoTela');
          var v = document.getElementById('videoLogin');
          vt.classList.add('show');
          v.play().catch(function(){});
          v.onended = function() { window.location.href = '/painel'; };
          document.getElementById('btnPularVideo').onclick = function() { window.location.href = '/painel'; };
        } else {
          erro.textContent = d.erro || 'Login ou senha incorretos.'; erro.style.display = 'block';
        }
      }).catch(function() {
        erro.textContent = 'Erro ao conectar. Tente novamente.'; erro.style.display = 'block';
      });
    };
  </script>
</body>
</html>`);
});

app.post('/api/login', (req, res) => {
  const login = req.body && req.body.login;
  const senha = req.body && req.body.senha;
  if (!login || !senha) {
    return res.status(400).json({ sucesso: false, erro: 'Informe login e senha.' });
  }
  const usuario = validarLogin(login, senha);
  if (!usuario) {
    return res.status(401).json({ sucesso: false, erro: 'Login ou senha incorretos.' });
  }
  req.session.usuario = usuario.login;
  res.json({ sucesso: true, usuario: usuario.login });
});

app.post('/api/logout', (req, res) => {
  req.session.destroy();
  res.json({ sucesso: true });
});

app.get('/api/verificar-sessao', (req, res) => {
  res.json({ logado: !!(req.session && req.session.usuario), usuario: (req.session && req.session.usuario) || null });
});

app.get('/api/minha-api-key', async (req, res) => {
  const usuario = req.usuario;
  if (!usuario) return res.status(401).json({ erro: 'Não autenticado.' });
  try {
    const result = await obterOuCriarApiKey(usuario);
    res.json({ apiKey: result.key || null, prefixo: result.prefixo, nova: !result.existe });
  } catch (e) {
    res.status(500).json({ erro: e.message });
  }
});

app.post('/api/gerar-api-key', async (req, res) => {
  const usuario = req.usuario;
  if (!usuario) return res.status(401).json({ erro: 'Não autenticado.' });
  try {
    const key = await regenerarApiKey(usuario);
    res.json({ sucesso: true, apiKey: key });
  } catch (e) {
    res.status(500).json({ erro: e.message });
  }
});

// Estado do cliente WhatsApp (por usuário) - cada usuário tem seu próprio WhatsApp
const clientesPorUsuario = {};
function getEstadoCliente(usuario) {
  if (!usuario) return null;
  return clientesPorUsuario[usuario] || null;
}

function iniciarWhatsApp(usuario) {
  if (!usuario) return;
  if (clientesPorUsuario[usuario] && (clientesPorUsuario[usuario].cliente || clientesPorUsuario[usuario].iniciando)) return;
  console.log('[WhatsApp] [' + usuario + '] Iniciando cliente...');
  const estado = { cliente: null, conectado: false, qrAtual: null, qrDataUrl: null, conexaoInfo: null, iniciando: true };
  clientesPorUsuario[usuario] = estado;

  const cliente = new Client({
    authStrategy: new LocalAuth({ dataPath: path.join(__dirname, '..', 'sessao-whatsapp-' + usuario) }),
    puppeteer: {
      headless: true,
      args: [
        '--no-sandbox',
        '--disable-setuid-sandbox',
        '--disable-dev-shm-usage',
        '--disable-accelerated-2d-canvas',
        '--disable-gpu',
        '--no-first-run'
      ]
    }
  });

  // Quando gerar QR Code (primeira conexão ou sessão expirada)
  cliente.on('qr', async (qr) => {
    estado.qrAtual = qr;
    qrcodeTerminal.generate(qr, { small: true });
    console.log('\n[WhatsApp] [' + usuario + '] QR Code gerado.');
    try {
      const urlQr = await qrcode.toDataURL(qr);
      // Se é o primeiro QR que recebemos, emite imediatamente para reduzir latência perceptível.
      if (!estado._lastQrData) {
        estado.qrDataUrl = urlQr;
        estado._lastQrData = urlQr;
        estado._lastQrEmitAt = Date.now();
        io.emit('conexaoAtualizada', { usuario, conectado: false, qrDataUrl: estado.qrDataUrl });
      } else {
        // Debounce: guarda o último QR recebido e emite apenas após pequeno atraso
        if (!estado._pending) estado._pending = {};
        estado._pending.qr = urlQr;
        // limpa timer anterior
        if (estado._pending.timer) clearTimeout(estado._pending.timer);
        // aguarda 900ms sem alterações para emitir — evita piscadas quando chegam vários eventos rápidos
        estado._pending.timer = setTimeout(() => {
          try {
            const pending = estado._pending && estado._pending.qr;
            if (!pending) return;
            if (!estado._lastQrData || estado._lastQrData !== pending) {
              estado.qrDataUrl = pending;
              estado._lastQrData = pending;
              estado._lastQrEmitAt = Date.now();
              io.emit('conexaoAtualizada', { usuario, conectado: false, qrDataUrl: estado.qrDataUrl });
            }
          } catch (e) { console.error('Erro ao emitir QR debounced:', e && e.message); }
        }, 900);
      }
    } catch (e) {
      console.error('Erro ao gerar QR:', e.message);
    }
  });

  // Se der falha na autenticação (ex.: QR expirado ou rejeitado)
  cliente.on('auth_failure', (msg) => {
    console.error('[WhatsApp] [' + usuario + '] Falha na autenticação:', msg);
  });

  // Quando estiver pronto para usar
  cliente.on('ready', () => {
    estado.conectado = true;
    estado.qrAtual = null;
    estado.qrDataUrl = null;
    // limpa timers pendentes do QR quando conectado
    try {
      if (estado._pending && estado._pending.timer) { clearTimeout(estado._pending.timer); }
      delete estado._pending;
    } catch (e) {}
    let numero = '';
    try {
      if (cliente.info && cliente.info.wid) {
        const wid = cliente.info.wid;
        numero = (wid.user || (typeof wid === 'string' ? wid : wid._serialized || '')).replace('@c.us', '').replace('@s.whatsapp.net', '');
      }
    } catch (_) { }
    estado.conexaoInfo = { numero: numero || 'N/A', dataConexao: new Date().toISOString() };
    addLog('info', '[' + usuario + '] WhatsApp conectado: ' + (numero || 'conectado'));
    io.emit('conexaoAtualizada', { usuario, conectado: true, ...estado.conexaoInfo });
  });

  // Quando desconectar
  cliente.on('disconnected', (motivo) => {
    estado.conectado = false;
    estado.conexaoInfo = null;
    // limpa timers pendentes do QR quando desconectar
    try {
      if (estado._pending && estado._pending.timer) { clearTimeout(estado._pending.timer); }
      delete estado._pending;
    } catch (e) {}
    addLog('aviso', '[' + usuario + '] WhatsApp desconectado: ' + motivo);
    io.emit('conexaoAtualizada', { usuario, conectado: false });
  });

  // Recebe mensagens (para enviar ao front-end se houver socket)
  cliente.on('message', async (msg) => {
    try {
      const chat = await msg.getChat();
      const sender = msg.from;
      const content = msg.body || '';
      const timestamp = msg.timestamp || Date.now();
      const isGroup = chat.isGroup || false;
      const senderName = isGroup ? (msg.author || '') : (chat.name || '');

      addLog('mensagem', `[${usuario}] Recebida de ${senderName || sender}: ${content}`);

      if (io) {
        io.emit('novaMensagem', {
          usuario,
          chatId: chat.id && chat.id._serialized ? chat.id._serialized : (chat.id || ''),
          sender,
          senderName,
          content,
          timestamp,
          isGroup,
          fromMe: !!msg.fromMe
        });
      }
    } catch (e) {
      addLog('erro', 'Erro ao processar mensagem recebida: ' + (e && e.message ? e.message : String(e)));
    }
  });

  // Atualizações de status de mensagem (tics)
  cliente.on('message_ack', async (msg, ack) => {
    try {
      var status = 'desconhecido';
      // ack: 0 - criando, 1 - enviado, 2 - entregue, 3 - lido
      if (ack === 1) status = 'enviado';
      if (ack === 2) status = 'entregue';
      if (ack === 3) status = 'lido';
      const msgId = msg && msg.id ? (msg.id._serialized || msg.id.id || '') : '';
      let chatId = '';
      try {
        const chat = await msg.getChat();
        chatId = chat && chat.id ? (chat.id._serialized || chat.id || '') : '';
      } catch (_) { }
      addLog('status', `[${usuario}] Mensagem ${msgId} - ${status}`);
      if (io) {
        io.emit('atualizarStatus', { usuario, messageId: msgId, chatId, status });
      }
    } catch (e) {
      addLog('erro', 'Erro ao processar status de mensagem: ' + (e && e.message ? e.message : String(e)));
    }
  });

  estado.cliente = cliente;
  cliente.initialize().then(function () {
    estado.iniciando = false;
  }).catch((err) => {
    estado.iniciando = false;
    console.error('[WhatsApp] [' + usuario + '] Erro ao iniciar:', err.message);
  });
}

function getCliente(usuario) {
  iniciarWhatsApp(usuario);
  const estado = getEstadoCliente(usuario);
  return estado ? estado.cliente : null;
}

// ----- Rotas da API (tudo em português) -----

/**
 * GET /
 * Informações da API
 */
app.get('/', (req, res) => {
  res.json({
    nome: 'Brazas APIs',
    versao: '1.0',
    idioma: 'pt-BR',
    rotas: {
      status: 'GET /status - Ver se o WhatsApp está conectado',
      qr: 'GET /qr - Ver QR Code para conectar (quando necessário)',
      enviar: 'POST /enviar - Enviar mensagem de texto',
      desconectar: 'POST /desconectar - Encerrar sessão (reinicia para gerar novo QR)'
    }
  });
});

/**
 * GET /status
 * Retorna se o WhatsApp está conectado ou não
 */
app.get('/status', (req, res) => {
  const estado = getEstadoCliente(req.usuario);
  const conectado = estado ? estado.conectado : false;
  res.json({
    conectado,
    mensagem: conectado ? 'WhatsApp conectado. Pode enviar mensagens.' : 'Aguardando leitura do QR Code. Acesse a aba Conexão.'
  });
});

/**
 * GET /api/conexao
 * Retorna informações da conexão: número, data conectou, tempo online
 */
app.get('/api/conexao', (req, res) => {
  const estado = getEstadoCliente(req.usuario);
  const conexaoInfo = estado ? estado.conexaoInfo : null;
  const conectado = estado ? estado.conectado : false;
  if (!conectado || !conexaoInfo) {
    return res.json({
      conectado: false,
      numero: null,
      dataConexao: null,
      tempoOnline: null
    });
  }
  const dataConexao = new Date(conexaoInfo.dataConexao);
  const segundos = Math.floor((Date.now() - dataConexao.getTime()) / 1000);
  const h = Math.floor(segundos / 3600);
  const m = Math.floor((segundos % 3600) / 60);
  const s = segundos % 60;
  const tempoOnline = (h > 0 ? h + 'h ' : '') + (m > 0 ? m + 'min ' : '') + s + 's';
  res.json({
    conectado: true,
    numero: conexaoInfo.numero,
    dataConexao: conexaoInfo.dataConexao,
    tempoOnline,
    tempoOnlineSegundos: segundos
  });
});

/**
 * GET /api/conversas
 * Lista conversas (estilo WhatsApp): nome, última mensagem, hora
 */
app.get('/api/conversas', async (req, res) => {
  const cliente = getCliente(req.usuario);
  const estado = getEstadoCliente(req.usuario);
  if (!estado || !estado.conectado || !cliente) {
    return res.status(503).json({ erro: 'WhatsApp não conectado. Escaneie o QR Code na aba Conexão.' });
  }
  const skipFotos = req.query.fotos !== '1' && req.query.fotos !== 'true';
  try {
    const chats = await cliente.getChats();
    const conversas = [];
    for (const chat of chats) {
      let ultimaMensagem = '';
      let hora = null;
      let ts = 0;
      try {
        const msgs = await chat.fetchMessages({ limit: 1 });
        if (msgs && msgs.length > 0) {
          const m = msgs[0];
          ultimaMensagem = m.body || (m.type !== 'chat' ? '[' + m.type + ']' : '');
          if (m.timestamp) {
            ts = m.timestamp;
            hora = new Date(m.timestamp * 1000);
          }
        }
      } catch (_) { }
      const id = chat.id && chat.id._serialized ? chat.id._serialized : (chat.id || '');
      let foto = null;
      if (!skipFotos) {
        try {
          foto = await cliente.getProfilePicUrl(id);
        } catch (_) { }
      }
      conversas.push({
        id,
        nome: chat.name || 'Sem nome',
        ultimaMensagem: ultimaMensagem || '—',
        hora: hora ? hora.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }) : '—',
        naoLidas: chat.unreadCount || 0,
        isGroup: chat.isGroup || false,
        timestamp: ts,
        foto
      });
    }
    conversas.sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0));
    res.json({ conversas });
  } catch (err) {
    res.status(500).json({ erro: String(err.message || err) });
  }
});

/**
 * GET /api/conversas/:id/mensagens
 * Mensagens de uma conversa. Query: limit (padrão 50, máx 500), before (id para paginação)
 */
app.get('/api/conversas/:id/mensagens', async (req, res) => {
  const cliente = getCliente(req.usuario);
  const estado = getEstadoCliente(req.usuario);
  if (!estado || !estado.conectado || !cliente) {
    return res.status(503).json({ erro: 'WhatsApp não conectado.' });
  }
  const chatId = req.params.id;
  let limit = parseInt(req.query.limit, 10) || 50;
  if (limit > 500) limit = 500;
  if (limit < 1) limit = 50;
  try {
    const chat = await cliente.getChatById(chatId);
    const msgs = await chat.fetchMessages({ limit });
    const mensagens = (msgs || []).map(m => {
      let status = 'enviando';
      const a = m.ack;
      if (a === 1) status = 'enviado';
      else if (a === 2) status = 'entregue';
      else if (a === 3) status = 'lido';
      return {
        id: m.id && m.id._serialized ? m.id._serialized : (m.id && m.id.id ? m.id.id : ''),
        body: m.body || (m.type !== 'chat' ? '[' + m.type + ']' : ''),
        fromMe: !!m.fromMe,
        timestamp: m.timestamp,
        hora: m.timestamp ? new Date(m.timestamp * 1000).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }) : '',
        tipo: m.type || 'chat',
        status,
        hasMedia: !!m.hasMedia
      };
    });
    res.json({ nome: chat.name || 'Sem nome', mensagens });
  } catch (err) {
    res.status(500).json({ erro: String(err.message || err) });
  }
});

/**
 * GET /api/grupos-contatos
 * Lista todos os contatos que estão nos grupos do WhatsApp conectado
 */
app.get('/api/grupos-contatos', async (req, res) => {
  const cliente = getCliente(req.usuario);
  const estado = getEstadoCliente(req.usuario);
  if (!estado || !estado.conectado || !cliente) {
    return res.status(503).json({ erro: 'WhatsApp não conectado.' });
  }
  try {
    const chats = await cliente.getChats();
    const grupos = chats.filter(c => c.isGroup);
    const mapaContatos = new Map();
    for (const grupo of grupos) {
      const nomeGrupo = grupo.name || 'Sem nome';
      let participantes = [];
      try {
        participantes = grupo.participants || [];
      } catch (_) { }
      for (const p of participantes) {
        const id = (p.id && p.id._serialized) ? p.id._serialized : (typeof p.id === 'string' ? p.id : '');
        const numero = id.replace('@c.us', '').replace('@s.whatsapp.net', '');
        if (!numero) continue;
        let nomeContato = numero;
        try {
          const contact = await cliente.getContactById(id);
          if (contact && contact.pushname) nomeContato = contact.pushname;
        } catch (_) { }
        if (!mapaContatos.has(numero)) {
          mapaContatos.set(numero, { numero, nome: nomeContato, grupos: [] });
        }
        const contato = mapaContatos.get(numero);
        if (!contato.grupos.includes(nomeGrupo)) contato.grupos.push(nomeGrupo);
      }
    }
    const contatos = Array.from(mapaContatos.values()).sort((a, b) => (a.nome || a.numero).localeCompare(b.nome || b.numero));
    res.json({ contatos, total: contatos.length });
  } catch (err) {
    res.status(500).json({ erro: String(err.message || err) });
  }
});

/**
 * GET /api/grupos
 * Lista grupos com os participantes de cada um (para entrar no grupo e ver/copiar/enviar)
 */
app.get('/api/grupos', async (req, res) => {
  const cliente = getCliente(req.usuario);
  const estado = getEstadoCliente(req.usuario);
  if (!estado || !estado.conectado || !cliente) {
    return res.status(503).json({ erro: 'WhatsApp não conectado.' });
  }
  try {
    const chats = await cliente.getChats();
    const gruposChat = chats.filter(c => c.isGroup);
    const grupos = [];
    for (const grupo of gruposChat) {
      const id = grupo.id && grupo.id._serialized ? grupo.id._serialized : (grupo.id || '');
      const nome = grupo.name || 'Sem nome';
      let participantes = [];
      try {
        participantes = grupo.participants || [];
      } catch (_) { }
      const contatos = [];
      let foto = null;
      try {
        // tenta obter foto do grupo (se disponível)
        foto = await cliente.getProfilePicUrl(id);
      } catch (_) { foto = null; }
      for (const p of participantes) {
        const pid = (p.id && p.id._serialized) ? p.id._serialized : (typeof p.id === 'string' ? p.id : '');
        const numero = pid.replace('@c.us', '').replace('@s.whatsapp.net', '');
        if (!numero) continue;
        let nomeContato = numero;
        try {
          const contact = await cliente.getContactById(pid);
          if (contact && contact.pushname) nomeContato = contact.pushname;
        } catch (_) { }
        contatos.push({ numero, nome: nomeContato });
      }
      grupos.push({ id, nome, contatos, foto, participantes: contatos.length });
    }
    res.json({ grupos });
  } catch (err) {
    res.status(500).json({ erro: String(err.message || err) });
  }
});

/**
 * GET /qr
 * Retorna o QR Code em base64 (para exibir em HTML) ou instrução para escanear
 */
app.get('/qr', async (req, res) => {
  const estado = getEstadoCliente(req.usuario);
  const conectado = estado ? estado.conectado : false;
  // Se foi pedido JSON explicitamente, retorna estrutura JSON legível pelo frontend
  if (req.query.json) {
    if (conectado) return res.json({ conectado: true, mensagem: 'Já está conectado. Não é necessário QR Code.' });
    if (estado && estado.qrDataUrl) return res.json({ conectado: false, qrDataUrl: estado.qrDataUrl });
    return res.json({ aguardando: true, mensagem: 'Aguardando geração do QR Code. Tente novamente em alguns segundos.' });
  }
  if (conectado) {
    return res.json({ conectado: true, mensagem: 'Já está conectado. Não é necessário QR Code.' });
  }
  if (estado && estado.qrDataUrl) {
    return res.send(`<html><body style="font-family:sans-serif;text-align:center;padding:2rem"><h2>Escaneie com o WhatsApp</h2><img src="${estado.qrDataUrl}" alt="QR Code" /><p>Abra o WhatsApp no celular → Dispositivos conectados → Conectar um dispositivo.</p></body></html>`);
  }
  res.json({ aguardando: true, mensagem: 'Aguardando geração do QR Code. Tente novamente em alguns segundos.' });
});

/**
 * GET /qr-pagina
 * Sempre retorna HTML (para usar no painel): mostra QR ou "Conectado"
 */
app.get('/qr-pagina', (req, res) => {
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  const usuario = req.usuario;
  iniciarWhatsApp(usuario);
  const estado = getEstadoCliente(usuario);
  const conectado = estado ? estado.conectado : false;
  const qrDataUrl = estado ? estado.qrDataUrl : null;
  if (conectado) {
    return res.send('<div style="font-family:\'Plus Jakarta Sans\',sans-serif;text-align:center;padding:1.5rem;background:linear-gradient(135deg,#ccfbf1,#99f6e4);border-radius:12px;color:#0f766e;font-weight:600;">✓ WhatsApp conectado! Use o formulário abaixo para enviar mensagens.</div>');
  }
  if (qrDataUrl) {
    return res.send(
      '<div style="font-family:\'Plus Jakarta Sans\',sans-serif;text-align:center;padding:1.5rem;">' +
      '<h3 style="margin:0 0 0.5rem;color:#1f2937;font-size:1.1rem;">Escaneie com o WhatsApp</h3>' +
      '<p style="color:#b45309;font-weight:600;font-size:0.9rem;">O QR expira em ~60 segundos. A página atualiza sozinha.</p>' +
      '<img src="' + qrDataUrl + '" alt="QR Code" style="max-width:320px;height:auto;border-radius:12px;margin:0.75rem 0;" />' +
      '<p style="color:#6b7280;font-size:0.9rem;">Celular: WhatsApp → Configurações → Dispositivos conectados → Conectar um dispositivo</p>' +
      '</div>'
    );
  }
  res.send('<div style="font-family:\'Plus Jakarta Sans\',sans-serif;text-align:center;padding:1.5rem;color:#6b7280;">Aguardando QR Code... A página atualiza sozinha.</div>');
});

/**
 * GET /painel
 * Painel Brazas APIs – design moderno
 */
app.get('/painel', (req, res) => {
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  const usuarioPainel = (req.usuario || '').replace(/[<>"']/g, '');
  // Garante que iniciamos o cliente WhatsApp para este usuário ao abrir o painel
  try { iniciarWhatsApp(req.usuario); } catch (e) { /* silencioso */ }
  res.send(`
<!DOCTYPE html>
<html lang="pt-BR">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <meta http-equiv="X-UA-Compatible" content="IE=edge">
  <title>Brazas APIs – WhatsApp</title>
  <link rel="preconnect" href="https://fonts.googleapis.com">
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
  <link href="https://fonts.googleapis.com/css2?family=Plus+Jakarta+Sans:wght@400;500;600;700&display=swap" rel="stylesheet">
  <style>
    :root {
      --sidebar: #0d1117;
      --sidebar-hover: #161b22;
      --accent: #00a884;
      --accent-hover: #06cf9c;
      --card: #ffffff;
      --bg: #f0f2f5;
      --text: #1f2937;
      --text-muted: #6b7280;
      --border: #e5e7eb;
      --success: #0d9488;
      --error: #dc2626;
    }
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body { font-family: 'Plus Jakarta Sans', sans-serif; background: var(--bg); color: var(--text); min-height: 100vh; display: flex; }
    .sidebar {
      width: 260px; min-height: 100vh; background: var(--sidebar); color: #fff; padding: 1.5rem 0; flex-shrink: 0;
    }
    .logo { padding: 0 1.5rem 1.5rem; border-bottom: 1px solid rgba(255,255,255,0.08); margin-bottom: 1rem; }
    .logo h1 { font-size: 1.35rem; font-weight: 700; color: #fff; display: flex; align-items: center; gap: 0.5rem; }
    .logo span { color: var(--accent); }
    .logo-icon { width: 36px; height: 36px; background: linear-gradient(135deg, var(--accent), #06cf9c); border-radius: 10px; display: inline-flex; align-items: center; justify-content: center; font-weight: 800; font-size: 1rem; flex-shrink: 0; }
    .nav-item { padding: 0.75rem 1.5rem; color: #9ca3af; font-size: 0.95rem; display: flex; align-items: center; gap: 0.75rem; transition: background .2s, color .2s; cursor: pointer; user-select: none; width: 100%; text-align: left; border: none; background: transparent; font-family: inherit; }
    .nav-item:hover { background: var(--sidebar-hover); color: #fff; }
    .nav-item:active { opacity: 0.9; }
    .nav-item.active { background: rgba(0,168,132,0.15); color: var(--accent); border-left: 3px solid var(--accent); }
    .nav-item svg { width: 20px; height: 20px; opacity: 0.9; }
    .main { flex: 1; padding: 2rem; overflow-y: auto; }
    .topbar { margin-bottom: 1.75rem; }
    .topbar h2 { font-size: 1.5rem; font-weight: 700; color: var(--text); }
    .topbar p { color: var(--text-muted); font-size: 0.9rem; margin-top: 0.25rem; }
    .card {
      background: var(--card); border-radius: 16px; padding: 1.75rem; margin-bottom: 1.5rem;
      box-shadow: 0 1px 3px rgba(0,0,0,0.06); border: 1px solid var(--border);
    }
    .card-title { font-size: 1.1rem; font-weight: 600; color: var(--text); margin-bottom: 1rem; display: flex; align-items: center; gap: 0.5rem; }
    .card-title .num { width: 28px; height: 28px; background: var(--accent); color: #fff; border-radius: 8px; display: inline-flex; align-items: center; justify-content: center; font-size: 0.85rem; }
    .aviso { font-size: 0.875rem; color: var(--text-muted); margin-top: 0.5rem; line-height: 1.5; }
    iframe { width: 100%; height: 320px; border: none; border-radius: 12px; background: #fafafa; }
    label { display: block; margin-bottom: 0.4rem; font-weight: 600; color: var(--text); font-size: 0.9rem; }
    input[type="text"], textarea { width: 100%; padding: 0.75rem 1rem; border: 1px solid var(--border); border-radius: 10px; font-size: 1rem; margin-bottom: 1rem; font-family: inherit; transition: border-color .2s, box-shadow .2s; }
    input:focus, textarea:focus { outline: none; border-color: var(--accent); box-shadow: 0 0 0 3px rgba(0,168,132,0.15); }
    textarea { min-height: 110px; resize: vertical; }
    .file-wrap { margin-bottom: 1rem; }
    input[type="file"] { font-size: 0.9rem; color: var(--text-muted); }
    .btn-enviar { width: 100%; padding: 0.9rem; background: linear-gradient(135deg, var(--accent), #06cf9c); color: #fff; border: none; border-radius: 10px; font-size: 1rem; font-weight: 600; cursor: pointer; font-family: inherit; transition: transform .15s, box-shadow .2s; }
    .btn-enviar:hover { box-shadow: 0 4px 14px rgba(0,168,132,0.4); transform: translateY(-1px); }
    .btn-enviar:disabled { background: #9ca3af; cursor: not-allowed; transform: none; box-shadow: none; }
    #resultado { margin-top: 1rem; padding: 0.9rem 1rem; border-radius: 10px; display: none; font-size: 0.95rem; font-weight: 500; }
    #resultado.sucesso { background: #ccfbf1; color: #0f766e; border: 1px solid #99f6e4; }
    #resultado.erro { background: #fee2e2; color: #b91c1c; border: 1px solid #fecaca; }
    .status-badge { display: inline-flex; align-items: center; gap: 0.5rem; padding: 0.4rem 0.75rem; border-radius: 999px; font-size: 0.85rem; font-weight: 600; margin-bottom: 1rem; }
    .status-badge.online { background: #ccfbf1; color: #0f766e; }
    .status-badge.offline { background: #fef3c7; color: #b45309; }
    .status-dot { width: 8px; height: 8px; border-radius: 50%; background: currentColor; animation: pulse 2s infinite; }
    .status-badge.offline .status-dot { background: #f59e0b; animation: none; }
    @keyframes pulse { 0%,100%{ opacity:1 } 50%{ opacity:0.6 } }
    .tab-pane { display: none; }
    .tab-pane.active { display: block; }
    .lista-conversas { max-height: 70vh; overflow-y: auto; background: #fff; border-radius: 12px; border: 1px solid var(--border); }
    .conv-item { display: flex; align-items: center; gap: 1rem; padding: 0.85rem 1rem; border-bottom: 1px solid rgba(0,0,0,0.06); cursor: pointer; transition: background .15s; }
    .conv-item:hover { background: #f0f2f5; }
    .conv-item:active { background: #e4e6eb; }
    .conv-avatar { width: 52px; height: 52px; border-radius: 50%; overflow: hidden; flex-shrink: 0; position: relative; background: var(--accent); }
    .conv-body { flex: 1; min-width: 0; }
    .conv-nome { font-weight: 600; color: var(--text); margin-bottom: 0.2rem; }
    .conv-msg { font-size: 0.9rem; color: var(--text-muted); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .conv-meta { text-align: right; flex-shrink: 0; }
    .conv-hora { font-size: 0.85rem; color: var(--text-muted); }
    .conv-badge { background: var(--accent); color: #fff; font-size: 0.75rem; padding: 0.15rem 0.5rem; border-radius: 999px; margin-top: 0.25rem; }
    .secao-titulo { font-size: 0.9rem; font-weight: 700; color: var(--text-muted); text-transform: uppercase; letter-spacing: 0.05em; margin: 1rem 0 0.5rem; padding-bottom: 0.35rem; border-bottom: 1px solid var(--border); }
    .secao-titulo:first-child { margin-top: 0; }
    .btn-atualizar { padding: 0.5rem 1rem; background: var(--accent); color: #fff; border: none; border-radius: 8px; font-weight: 600; cursor: pointer; font-family: inherit; margin-bottom: 1rem; }
    .btn-atualizar:hover { background: var(--accent-hover); }
    .btn-desconectar { padding: 0.5rem 1rem; background: #dc2626; color: #fff; border: none; border-radius: 8px; font-weight: 600; cursor: pointer; font-family: inherit; margin-top: 0.5rem; }
    .btn-desconectar:hover { background: #b91c1b; }
    .lista-contatos { max-height: 60vh; overflow-y: auto; }
    .contato-item { display: flex; align-items: center; justify-content: space-between; padding: 0.75rem 1rem; border-bottom: 1px solid var(--border); }
    .contato-item:hover { background: #f9fafb; }
    .contato-numero { font-family: monospace; font-size: 0.9rem; color: var(--text-muted); }
    .contato-grupos { font-size: 0.8rem; color: var(--text-muted); margin-top: 0.25rem; }
    .lista-grupos-cards { display: flex; flex-direction: column; gap: 0.5rem; }
    .grupo-card { display: flex; align-items: center; gap: 1rem; padding: 1rem; border: 1px solid var(--border); border-radius: 12px; cursor: pointer; transition: background .15s, box-shadow .15s; }
    .grupo-card:hover { background: #f9fafb; box-shadow: 0 2px 8px rgba(0,0,0,0.06); }
    .grupo-card-avatar { width: 52px; height: 52px; border-radius: 50%; background: linear-gradient(135deg, var(--accent), #06cf9c); color: #fff; display: flex; align-items: center; justify-content: center; font-weight: 700; font-size: 1.2rem; flex-shrink: 0; }
    .grupo-card-body { flex: 1; min-width: 0; }
    .grupo-card-nome { font-weight: 600; color: var(--text); }
    .grupo-card-count { font-size: 0.85rem; color: var(--text-muted); margin-top: 0.2rem; }
    .conv-avatar { position: relative; }
    .conv-avatar img { width: 100%; height: 100%; object-fit: cover; display: block; }
    .conv-avatar .conv-inicial { position: absolute; top: 0; left: 0; right: 0; bottom: 0; display: flex; align-items: center; justify-content: center; background: var(--accent); color: #fff; font-weight: 700; font-size: 1.1rem; }
    .chat-view { display: none; }
    .chat-view.active { display: block; }
    .chat-header { display: flex; align-items: center; gap: 1rem; margin-bottom: 1rem; padding-bottom: 1rem; border-bottom: 1px solid var(--border); }
    .chat-header h2 { font-size: 1.25rem; margin: 0; flex: 1; }
    .btn-voltar { padding: 0.5rem 1rem; background: var(--border); color: var(--text); border: none; border-radius: 8px; cursor: pointer; font-weight: 600; font-family: inherit; }
    .btn-voltar:hover { background: #e5e7eb; }
    .lista-mensagens { max-height: 55vh; overflow-y: auto; padding: 0.5rem 0; }
    .msg-item { max-width: 85%; margin-bottom: 0.5rem; padding: 0.6rem 0.9rem; border-radius: 12px; font-size: 0.95rem; }
    .msg-item.fromMe { margin-left: auto; background: #dcf8c6; color: #000; }
    .msg-item.fromThem { margin-right: auto; background: #fff; border: 1px solid var(--border); }
    .msg-item .msg-hora { font-size: 0.75rem; color: var(--text-muted); margin-top: 0.25rem; }
    .msg-item .msg-row { display: flex; align-items: flex-end; justify-content: space-between; gap: 0.5rem; }
    .msg-tick { font-size: 0.8rem; color: var(--text-muted); }
    .msg-tick.status-lido { color: #53bdeb; }
    .chat-sync { margin-top: 1rem; }
    .busca-input { width: 100%; padding: 0.6rem 1rem; border: 1px solid var(--border); border-radius: 10px; margin-bottom: 1rem; font-size: 0.95rem; }
    .tema-toggle { position: fixed; top: 1rem; right: 1rem; width: 44px; height: 44px; border-radius: 50%; border: 1px solid var(--border); background: var(--card); cursor: pointer; z-index: 100; box-shadow: 0 2px 8px rgba(0,0,0,0.1); transition: transform .2s; }
    .tema-toggle:hover { transform: scale(1.05); }
    .erro-toast { position: fixed; top: 1rem; left: 50%; transform: translateX(-50%); max-width: 90%; width: 500px; background: #fee2e2; color: #b91c1c; border: 2px solid #fecaca; border-radius: 12px; padding: 1rem 1.25rem; z-index: 9999; box-shadow: 0 4px 20px rgba(0,0,0,0.15); font-size: 0.9rem; }
    .erro-toast .erro-titulo { font-weight: 700; margin-bottom: 0.5rem; display: flex; align-items: center; gap: 0.5rem; }
    .erro-toast .erro-msg { margin-bottom: 0.75rem; font-family: monospace; font-size: 0.85rem; word-break: break-word; }
    .erro-toast .erro-solucao { background: #fff; padding: 0.75rem; border-radius: 8px; font-size: 0.85rem; color: #374151; margin-bottom: 0.75rem; border-left: 4px solid var(--accent); }
    .erro-toast .erro-fechar { background: #b91c1c; color: #fff; border: none; padding: 0.4rem 0.8rem; border-radius: 6px; cursor: pointer; font-weight: 600; font-size: 0.85rem; }
    .erro-toast .erro-fechar:hover { background: #991b1b; }
    body.tema-escuro { --bg: #111b21; --card: #202c33; --text: #e9edef; --text-muted: #8696a0; --border: #2a3942; --sidebar: #0b141a; --sidebar-hover: #1f2c33; }
    .hist-item { padding: 0.6rem 1rem; border-bottom: 1px solid var(--border); font-size: 0.9rem; }
    .hist-item .hist-msg { color: var(--text-muted); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .anim-fade { animation: animFade 0.3s ease; }
    @keyframes animFade { from { opacity: 0; transform: translateY(-4px); } to { opacity: 1; transform: translateY(0); } }
    @keyframes slideDown { from { opacity: 1; transform: translateY(0); } to { opacity: 0; transform: translateY(100vh); } }
    .status-saindo { animation: slideDown 0.8s ease forwards; }
    @media (max-width: 768px) { .sidebar { width: 72px; padding: 1rem 0; } .logo h1 span, .logo-icon + span, .nav-item span { display: none; } .logo { padding: 0 1rem 1rem; } .nav-item { padding: 0.75rem 1rem; justify-content: center; } .tema-toggle { top: 0.5rem; right: 0.5rem; } }
  </style>
</head>
<body>
  <aside class="sidebar">
    <div class="logo">
      <img id="appLogo" src="/logo" alt="Braza" class="app-logo" style="width:140px;display:block;margin:0 auto 0.5rem;" />
    </div>
    <nav>
      <button type="button" class="nav-item active" data-tab="tab-carregamento">
        <svg viewBox="0 0 24 24" fill="currentColor" width="20" height="20"><path d="M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm0 18c-4.42 0-8-3.58-8-8s3.58-8 8-8 8 3.58 8 8-3.58 8-8 8zm0-13c-2.76 0-5 2.24-5 5s2.24 5 5 5 5-2.24 5-5-2.24-5-5-5z"/></svg>
        <span>Carregamento</span>
      </button>
      <button type="button" class="nav-item" data-tab="tab-enviar">
        <svg viewBox="0 0 24 24" fill="currentColor" width="20" height="20"><path d="M2.01 21L23 12 2.01 3 2 10l15 2-15 2z"/></svg>
        <span>Enviar</span>
      </button>
      <button type="button" class="nav-item" data-tab="tab-sessao">
        <svg viewBox="0 0 24 24" fill="currentColor" width="20" height="20"><path d="M12 2a10 10 0 100 20 10 10 0 000-20zm1 14.5V13h2v-2h-2V7.5h-2V11H9v2h2v3.5h2z"/></svg>
        <span>Conexão</span>
      </button>
      <button type="button" class="nav-item" data-tab="tab-conversas">
        <svg viewBox="0 0 24 24" fill="currentColor" width="20" height="20"><path d="M20 2H4c-1.1 0-2 .9-2 2v18l4-4h14c1.1 0 2-.9 2-2V4c0-1.1-.9-2-2-2zm0 14H5.17L4 17.17V4h16v12z"/></svg>
        <span>Conversas</span>
      </button>
      <button type="button" class="nav-item" data-tab="tab-chat-web">
        <svg viewBox="0 0 24 24" fill="currentColor" width="20" height="20"><path d="M20 2H4c-1.1 0-2 .9-2 2v14c0 1.1.9 2 2 2h14l4 4V4c0-1.1-.9-2-2-2z"/></svg>
        <span>Chat Web</span>
      </button>
      <button type="button" class="nav-item" data-tab="tab-contatos">
        <svg viewBox="0 0 24 24" fill="currentColor" width="20" height="20"><path d="M16 11c1.66 0 2.99-1.34 2.99-3S17.66 5 16 5c-1.66 0-3 1.34-3 3s1.34 3 3 3zm-8 0c1.66 0 2.99-1.34 2.99-3S9.66 5 8 5C6.34 5 5 6.34 5 8s1.34 3 3 3zm0 2c-2.33 0-7 1.17-7 3.5V19h14v-2.5c0-2.33-4.67-3.5-7-3.5zm8 0c-.29 0-.62.02-.97.05 1.16.84 1.97 1.97 1.97 3.45V19h6v-2.5c0-2.33-4.67-3.5-7-3.5z"/></svg>
        <span>Contatos dos grupos</span>
      </button>
      <button type="button" class="nav-item" data-tab="tab-historico">
        <svg viewBox="0 0 24 24" fill="currentColor" width="20" height="20"><path d="M13 3c-4.97 0-9 4.03-9 9H1l3.89 3.89.07.14L9 12H6c0-3.87 3.13-7 7-7s7 3.13 7 7-3.13 7-7 7c-1.93 0-3.68-.79-4.94-2.06l-1.42 1.42C8.27 19.99 10.51 21 13 21c4.97 0 9-4.03 9-9s-4.03-9-9-9zm-1 5v5l4.28 2.54.72-1.21-3.5-2.08V8H12z"/></svg>
        <span>Histórico</span>
      </button>
      <button type="button" class="nav-item" data-tab="tab-chatbot">
        <svg viewBox="0 0 24 24" fill="currentColor" width="20" height="20"><path d="M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm1 15h-2v-2h2v2zm0-4h-2V7h2v6z"/></svg>
        <span>Chatbot</span>
      </button>
      <button type="button" class="nav-item" id="btnSair" style="margin-top:auto;border-top:1px solid rgba(255,255,255,0.1);">
        <svg viewBox="0 0 24 24" fill="currentColor" width="20" height="20"><path d="M17 7l-1.41 1.41L18.17 11H8v2h10.17l-2.58 2.58L17 17l5-5zM4 5h8V3H4c-1.1 0-2 .9-2 2v14c0 1.1.9 2 2 2h8v-2H4V5z"/></svg>
        <span>Sair</span>
      </button>
    </nav>
  </aside>
  <div id="erroToast" class="erro-toast" style="display:none;"></div>
  <main class="main">
    <div style="width:100%;display:flex;justify-content:center;">
      <img id="appLogoHeader" src="/logo" alt="Braza" style="height:200px;object-fit:contain;margin:0.5rem 0;" />
    </div>
    <button class="tema-toggle" id="temaToggle" title="Alternar tema">🌓</button>
    <div id="statusConexao" class="status-badge offline" style="position:fixed;top:1rem;right:4rem;z-index:99;"></div>
    <div id="tab-carregamento" class="tab-pane active">
      <div id="statusSincronizacao" class="topbar" style="transition: all 0.3s ease;">
        <h2 id="msgSincronizacao" style="margin:0;">Sincronizando conversas...</h2>
        <p id="msgDetalhe" style="margin:0.5rem 0 0 0;">Iniciando sincronização. Aguarde um momento.</p>
      </div>
      <div class="card" style="display:flex;flex-direction:column;align-items:center;justify-content:center;min-height:60vh;gap:1.5rem;">
        <div style="position:relative;width:80px;height:80px;">
          <div style="position:absolute;width:100%;height:100%;border:3px solid var(--accent);border-radius:50%;opacity:0.2;"></div>
          <div style="position:absolute;width:100%;height:100%;border:3px solid transparent;border-top-color:var(--accent);border-radius:50%;animation:spin 1s linear infinite;"></div>
        </div>
        <div style="text-align:center;color:var(--text-muted);">
          <p style="margin:0.5rem 0;font-size:1.1rem;font-weight:500;" id="carregamentoStatus">Processando dados...</p>
          <div style="width:300px;height:4px;background:#e5e7eb;border-radius:2px;margin-top:1rem;overflow:hidden;">
            <div id="carregamentoProgress" style="width:0%;height:100%;background:var(--accent);transition:width .3s;"></div>
          </div>
        </div>
      </div>
      <style>
        @keyframes spin {
          to { transform: rotate(360deg); }
        }
      </style>
    </div>
    <div id="tab-enviar" class="tab-pane">
      <div class="topbar">
        <h2>Enviar mensagens</h2>
        <p>Conecte seu WhatsApp e envie texto ou fotos para um ou vários números.</p>
      </div>
      
      <div id="envioCategorias" style="display:flex;gap:0.5rem;margin-bottom:1rem;align-items:center;flex-wrap:wrap;">
        <button type="button" class="category-btn" data-cat="simples" style="padding:0.6rem 0.9rem;border-radius:8px;border:1px solid var(--border);background:var(--card);cursor:pointer;">Mensagens / Foto</button>
        <button type="button" class="category-btn" data-cat="massa" style="padding:0.6rem 0.9rem;border-radius:8px;border:1px solid var(--border);background:var(--card);cursor:pointer;">Envio em massa</button>
        <button type="button" class="category-btn" data-cat="agendar" style="padding:0.6rem 0.9rem;border-radius:8px;border:1px solid var(--border);background:var(--card);cursor:pointer;">Agendar envio</button>
      </div>

      <div class="card" data-cat-panel="simples">
        <div class="card-title"><span class="num">2</span> Mensagem ou foto</div>
        <form id="formEnviar">
          <label for="numero">Número(s)</label>
          <input type="text" id="numero" placeholder="558399021198 ou 558399021198,558399169180" required />
          <label for="mensagem">Mensagem (ou legenda da foto)</label>
          <textarea id="mensagem" placeholder="Digite sua mensagem..." required></textarea>
          <div class="file-wrap">
            <label for="foto">Anexar foto (opcional)</label>
            <input type="file" id="foto" name="foto" accept="image/*" />
          </div>
          <button type="submit" id="btnEnviar" class="btn-enviar">Enviar</button>
        </form>
        <div id="resultado"></div>
        <div class="secao-titulo" style="margin-top:1.5rem;">Envio em massa (CSV/TXT)</div>
        <p class="aviso">Arquivo com um número por linha, ou separados por vírgula/ponto-e-vírgula.</p>
        <form id="formCsv">
          <input type="file" id="arquivoCsv" accept=".csv,.txt" />
          <label for="mensagemCsv">Mensagem</label>
          <textarea id="mensagemCsv" placeholder="Mensagem para todos..." rows="2"></textarea>
          <button type="submit" class="btn-enviar">Enviar para números do arquivo</button>
        </form>
        <div class="secao-titulo" style="margin-top:1.5rem;">Agendar envio</div>
        <form id="formAgendar">
          <label for="dataAgendar">Data e hora</label>
          <input type="datetime-local" id="dataAgendar" required />
          <label for="numerosAgendar">Números (separados por vírgula)</label>
          <input type="text" id="numerosAgendar" placeholder="558399021198,558399169180" />
          <label for="mensagemAgendar">Mensagem</label>
          <textarea id="mensagemAgendar" placeholder="Mensagem agendada..." rows="2"></textarea>
          <button type="submit" class="btn-enviar">Agendar</button>
        </form>
      </div>
    </div>

    <div id="tab-sessao" class="tab-pane">
      <div class="topbar">
        <h2>Conexão WhatsApp</h2>
        <p>Gerencie sua sessão: conecte, veja o status e desconecte quando quiser.</p>
      </div>
      <div id="conexaoInfoCard" class="card" style="display:none;">
        <div class="card-title"><span class="num">1</span> Sessão conectada</div>
        <div id="conexaoInfoDetalhes" style="display:grid;gap:0.75rem;margin-bottom:1rem;">
          <div style="display:flex;align-items:center;gap:0.5rem;"><strong>Número:</strong> <span id="conexaoNumero" style="font-family:monospace;color:var(--accent);">—</span></div>
          <div style="display:flex;align-items:center;gap:0.5rem;"><strong>Conectado em:</strong> <span id="conexaoData">—</span></div>
          <div style="display:flex;align-items:center;gap:0.5rem;"><strong>Tempo online:</strong> <span id="conexaoTempo">—</span></div>
        </div>
        <button type="button" id="btnDesconectar" class="btn-desconectar">Desconectar WhatsApp</button>
        <p class="aviso" style="margin-top:0.5rem;">Ao desconectar, será necessário escanear o QR Code novamente.</p>
      </div>
      <div id="conexaoQrCard" class="card" style="display:none;text-align:center;">
        <div class="card-title"><span class="num">1</span> Escanear QR Code</div>
        <p class="aviso" style="margin-bottom:0.5rem;color:var(--accent);font-weight:700;">Abra o WhatsApp no celular → <strong>Dispositivos conectados</strong> → <strong>Conectar um dispositivo</strong></p>
        <p class="aviso" style="margin-bottom:0.25rem;color:var(--accent);font-weight:600;">Aparecerá o QR Code aqui quando necessário.</p>
        <div id="qrContainer" style="display:flex;justify-content:center;align-items:center;min-height:240px;overflow:visible;">
          <img id="qrImage" src="" alt="QR Code" style="max-width:380px;max-height:320px;width:100%;height:auto;border-radius:12px;padding:0.5rem;background:var(--card);box-shadow:0 6px 30px rgba(0,0,0,0.18);display:none;object-fit:contain;" />
          <div id="qrPlaceholder" style="color:var(--text-muted);">Aguardando QR...</div>
        </div>
      </div>
      <div class="card">
        <div class="card-title"><span class="num">2</span> Sincronizar conversas</div>
        <p class="aviso" style="margin-bottom:0.75rem;">Carrega as últimas mensagens de todas as conversas (até 200 por chat).</p>
        <button type="button" id="btnSincronizarTudo" class="btn-atualizar">Sincronizar todas as conversas</button>
        <div id="contatosLista" style="margin-top:1rem;"></div>
      </div>
      <div class="card">
        <div class="card-title"><span class="num">3</span> API Key</div>
        <p class="aviso" style="margin-bottom:0.75rem;">Use no header <code>x-api-key</code> para acessar a API sem login no navegador.</p>
        <div id="apiKeyArea" style="margin-bottom:1rem;">
          <div style="display:flex;gap:0.5rem;align-items:center;flex-wrap:wrap;">
            <input type="text" id="apiKeyDisplay" readonly style="flex:1;min-width:200px;font-family:monospace;font-size:0.9rem;" placeholder="Clique em Gerar ou Carregar" />
            <button type="button" id="btnCarregarApiKey" class="btn-atualizar">Carregar</button>
            <button type="button" id="btnGerarApiKey" class="btn-atualizar" style="background:#b91c1c;">Gerar nova</button>
          </div>
          <p id="apiKeyAviso" class="aviso" style="margin-top:0.5rem;display:none;"></p>
        </div>
      </div>
    </div>

    <div id="tab-conversas" class="tab-pane">
      <div id="conversasListaView">
        <div class="topbar">
          <h2>Conversas</h2>
          <p>Clique em uma conversa para abrir. Suas conversas no WhatsApp, como no app.</p>
        </div>
        <div class="card">
          <input type="text" class="busca-input" id="buscaConversas" placeholder="Buscar conversas..." />
          <div class="secao-titulo" id="tituloConversas">Conversas</div>
          <div id="listaConversas" class="lista-conversas"></div>
          <div class="secao-titulo" id="tituloGrupos">Grupos</div>
          <div id="listaGrupos" class="lista-conversas"></div>
        </div>
      </div>
      <div id="conversaChatView" class="chat-view">
        <div class="chat-header">
          <button type="button" class="btn-voltar" id="btnVoltarConversas">← Voltar</button>
          <h2 id="chatNomeTitulo">Conversa</h2>
        </div>
        <div class="card">
          <button type="button" class="btn-atualizar chat-sync" id="btnSincronizarAntigas">Carregar mais mensagens (até 200)</button>
          <div id="listaMensagens" class="lista-mensagens"></div>
        </div>
      </div>
    </div>

    <div id="tab-chat-web" class="tab-pane">
      <div class="topbar">
        <h2>Chat Web</h2>
        <p>Visualize e gereneie suas conversas direto aqui, como no WhatsApp Web.</p>
      </div>
      <div class="card">
        <input type="text" class="busca-input" id="buscaChatWeb" placeholder="Buscar conversas..." />
        <div id="listaConversasWeb" class="lista-conversas" style="max-height:70vh;"></div>
      </div>
      <div id="chatWebDetailView" class="chat-view" style="display:none;">
        <div class="chat-header">
          <button type="button" class="btn-voltar" id="btnVoltarChatWeb">← Voltar</button>
          <h2 id="chatWebNome">Conversa</h2>
        </div>
        <div class="card">
          <div id="listaMensagensWeb" class="lista-mensagens" style="max-height:50vh;"></div>
          <form id="formEnviarChatWeb" enctype="multipart/form-data" style="margin-top:0.75rem;">
            <div style="display:flex;gap:0.5rem;align-items:flex-end;">
              <textarea id="mensagemChatWeb" placeholder="Digite uma mensagem..." style="flex:1;max-height:120px;resize:vertical;padding:0.5rem;border-radius:6px;border:1px solid var(--border);"></textarea>
              <input id="arquivoChatWeb" type="file" accept="image/*,video/*" style="display:none;" />
              <button type="button" id="btnAnexarChatWeb" title="Anexar" class="btn-anexar" style="padding:0.5rem 0.6rem;">📎</button>
              <button type="submit" class="btn-enviar" style="padding:0.75rem 1rem;height:fit-content;">Enviar</button>
            </div>
          </form>
        </div>
      </div>
    </div>

    <div id="tab-contatos" class="tab-pane">
      <div id="contatosGruposListView">
        <div class="topbar">
          <h2>Contatos dos grupos</h2>
          <p>Clique em um grupo para ver todos os participantes e copiar ou enviar mensagem.</p>
        </div>
        <div class="card">
          <input type="text" class="busca-input" id="buscaGrupos" placeholder="Buscar grupos..." />
          <div id="listaGruposContatos" class="lista-grupos-cards"></div>
        </div>
      </div>
      <div id="contatosGrupoDetailView" class="chat-view">
        <div class="chat-header">
          <button type="button" class="btn-voltar" id="btnVoltarGrupos">← Voltar aos grupos</button>
          <h2 id="grupoDetailNome">Grupo</h2>
        </div>
        <div class="card">
          <button type="button" class="btn-atualizar" id="btnCopiarNumerosGrupo">Copiar números deste grupo</button>
          <button type="button" class="btn-atualizar" id="btnEnviarTodosGrupo" style="margin-left:0.5rem;">Enviar mensagem para todos</button>
          <div id="mensagemGrupoWrap" style="display:none; margin-top:1rem;">
            <label for="mensagemGrupo">Mensagem para todos do grupo</label>
            <textarea id="mensagemGrupo" placeholder="Digite a mensagem..." rows="3" style="width:100%; margin:0.5rem 0;"></textarea>
            <button type="button" class="btn-enviar" id="btnConfirmarEnviarGrupo">Enviar para todos</button>
          </div>
          <div id="listaContatosGrupo" class="lista-contatos"></div>
        </div>
      </div>
    </div>
    <div id="tab-historico" class="tab-pane">
      <div class="topbar">
        <h2>Histórico de envios</h2>
        <p>Últimos envios realizados pela API.</p>
      </div>
      <div class="card">
        <div id="listaHistorico" style="max-height:60vh;overflow-y:auto;"></div>
      </div>
    </div>
    <div id="tab-chatbot" class="tab-pane">
      <div class="topbar">
        <h2>Chatbot</h2>
        <p>Assistente de atendimento ao cliente. Disponível para responder dúvidas e encaminhar para agentes.</p>
      </div>
      <div class="card" style="display:flex;flex-direction:column;height:calc(100vh - 250px);">
        <div id="chatbotMessages" style="flex:1;overflow-y:auto;padding:1rem;border-bottom:1px solid var(--border);margin-bottom:0.75rem;display:flex;flex-direction:column;gap:0.75rem;">
          <div style="padding:0.75rem;background:var(--message-bg-received);border-radius:0.5rem;color:var(--text-secondary);font-size:0.9rem;">
            Olá! Sou um assistente automático. Como posso ajudá-lo?
          </div>
        </div>
        <form id="formChatbot" style="display:flex;gap:0.5rem;align-items:flex-end;">
          <input type="text" id="inputChatbot" placeholder="Digite sua mensagem..." style="flex:1;padding:0.75rem;border:1px solid var(--border);border-radius:0.5rem;background:var(--input-bg);color:var(--text);font-family:inherit;" />
          <button type="button" id="btnEnviarChatbot" class="btn-atualizar" style="padding:0.75rem 1rem;cursor:pointer;">Enviar</button>
        </form>
      </div>
    </div>
  </main>

  <script src="/socket.io/socket.io.js"></script>
  <script>
    var PAINEL_USUARIO = '${usuarioPainel}';
    // Ajusta logos para usar a rota /logo (evita 404s e garante fallback)
    (function resolveLogoStub() {
      try {
        var el = document.getElementById('appLogo'); if (el) el.src = '/logo';
        var el2 = document.getElementById('appLogoHeader'); if (el2) el2.src = '/logo';
      } catch (e) { /* silencioso */ }
    })();

    function initPainel() {
    function escapeHtml(s) { if (!s) return ''; var d = document.createElement('div'); d.textContent = s; return d.innerHTML; }
    function on(id, ev, fn) { var el = document.getElementById(id); if (el) el.addEventListener(ev, fn); }

    function sugerirSolucao(msg) {
      var m = (msg || '').toLowerCase();
      if (m.indexOf('failed to fetch') >= 0 || m.indexOf('network') >= 0 || m.indexOf('load') >= 0)
        return 'Servidor pode estar parado. Reinicie com: npm run iniciar';
      if (m.indexOf('503') >= 0 || m.indexOf('não conectado') >= 0 || m.indexOf('não está conectado') >= 0)
        return 'Escaneie o QR Code na aba Enviar para conectar o WhatsApp';
      if (m.indexOf('número inválido') >= 0 || m.indexOf('formato') >= 0)
        return 'Use o formato: 558399021198 (DDI + DDD + número, sem espaços)';
      if (m.indexOf('cors') >= 0) return 'Problema de CORS. Acesse pelo mesmo servidor (localhost:3000)';
      if (m.indexOf('401') >= 0) return 'Chave API inválida. Verifique a CHAVE_API no arquivo .env';
      return 'Verifique o Console (F12) para mais detalhes ou reinicie o servidor';
    }
    function showErro(titulo, msg, contexto) {
      var el = document.getElementById('erroToast');
      if (!el) return;
      var sol = sugerirSolucao(msg);
      el.innerHTML = '<div class="erro-titulo">⚠️ ' + escapeHtml(titulo || 'Erro') + '</div>' +
        '<div class="erro-msg">' + escapeHtml(msg || '') + '</div>' +
        '<div class="erro-solucao"><strong>Como resolver:</strong> ' + escapeHtml(sol) + '</div>' +
        '<button type="button" class="erro-fechar">Fechar</button>';
      el.style.display = 'block';
      el.querySelector('.erro-fechar').onclick = function() { el.style.display = 'none'; };
      if (contexto) console.error('[Brazas]', titulo, msg, contexto);
    }

    // Notificação de sucesso/aviso leve
    function showInfo(titulo, msg) {
      try {
        var el = document.getElementById('erroToast');
        if (!el) return;
        el.innerHTML = '<div class="erro-titulo">✅ ' + escapeHtml(titulo || 'Info') + '</div>' +
          '<div class="erro-msg">' + escapeHtml(msg || '') + '</div>' +
          '<button type="button" class="erro-fechar">Fechar</button>';
        el.style.display = 'block';
        el.style.borderColor = 'rgba(16,185,129,0.25)';
        el.querySelector('.erro-fechar').onclick = function() { el.style.display = 'none'; };
        setTimeout(function() { try { el.style.display = 'none'; } catch(e){} }, 4500);
      } catch (e) { console.log('showInfo error', e); }
    }
    
    window.onerror = function(msg, url, line, col, err) {
      showErro('Erro no JavaScript', (err && err.message) || msg + ' (linha ' + line + ')', { url: url, line: line });
      return true;
    };
    window.onunhandledrejection = function(e) {
      var msg = (e.reason && (e.reason.message || String(e.reason))) || 'Erro desconhecido';
      showErro('Erro na requisição', msg);
    };
    var qrImage = document.getElementById('qrImage');
    var lastQrData = null;
    var form = document.getElementById('formEnviar');
    var resultado = document.getElementById('resultado');
    var btn = document.getElementById('btnEnviar');
    var btnCarregarContatos = document.getElementById('btnCarregarContatos');
    var contatosLista = document.getElementById('contatosLista');
    var btnSincronizarTudo = document.getElementById('btnSincronizarTudo');
    var sincronizacaoStatus = document.getElementById('carregamentoStatus');
    var statusSincronizacao = document.getElementById('statusSincronizacao');
    var msgSincronizacao = document.getElementById('msgSincronizacao');
    var msgDetalhe = document.getElementById('msgDetalhe');

    var nav = document.querySelector('nav');
    if (nav) {
      nav.onclick = function(e) {
        var t = e.target;
        while (t && t !== nav) {
          if (t.classList && t.classList.contains('nav-item')) {
            var tabId = t.getAttribute('data-tab');
            if (tabId) {
              var allNav = document.querySelectorAll('.nav-item');
              for (var j = 0; j < allNav.length; j++) allNav[j].classList.remove('active');
              t.classList.add('active');
              var allPanes = document.querySelectorAll('.tab-pane');
              for (var k = 0; k < allPanes.length; k++) allPanes[k].classList.remove('active');
              var pane = document.getElementById(tabId);
              if (pane) pane.classList.add('active');
            }
            e.preventDefault();
            return;
          }
          t = t.parentNode;
        }
      };
    }

    // Sempre iniciar em tema escuro por padrão
    try { document.body.classList.add('tema-escuro'); localStorage.setItem('tema','escuro'); } catch(e) {}
    var temaBtn = document.getElementById('temaToggle');
    if (temaBtn) temaBtn.addEventListener('click', function() {
      document.body.classList.toggle('tema-escuro');
      localStorage.setItem('tema', document.body.classList.contains('tema-escuro') ? 'escuro' : 'claro');
    });

    // Helper para ativar aba por id (usa a mesma lógica visual do nav)
    function setActiveTab(tabId) {
      try {
        var allNav = document.querySelectorAll('.nav-item');
        for (var j = 0; j < allNav.length; j++) allNav[j].classList.remove('active');
        var n = document.querySelector('.nav-item[data-tab="' + tabId + '"]');
        if (n) n.classList.add('active');
        var allPanes = document.querySelectorAll('.tab-pane');
        for (var k = 0; k < allPanes.length; k++) allPanes[k].classList.remove('active');
        var pane = document.getElementById(tabId);
        if (pane) pane.classList.add('active');
      } catch (e) { /* silencioso */ }
    }
    // Ocultar imagens de logo quando não encontradas (fallback)
    try {
      var logos = document.querySelectorAll('.app-logo, img[alt="Braza"]');
      logos.forEach(function(img) {
        img.onerror = function() { this.style.display = 'none'; };
        // se carregar com sucesso, garante visibilidade
        img.onload = function() { this.style.display = ''; };
      });
    } catch(e) { /* silencioso */ }
    function atualizarStatus() {
      fetch('/status').then(function(r) { return r.json(); }).then(function(d) {
        var el = document.getElementById('statusConexao');
        if (!el) return;
        el.className = d.conectado ? 'status-badge online' : 'status-badge offline';
        el.innerHTML = '<span class="status-dot"></span>' + (d.conectado ? 'Conectado' : 'Desconectado');
      }).catch(function() {});
    }
    setInterval(atualizarStatus, 5000);
    atualizarStatus();

    var socket = null;
    try { socket = io(); } catch(e) { console.warn('Socket.io não disponível'); }
    if (socket) {
      socket.on('conexaoAtualizada', function(data) {
        if (data.usuario && data.usuario !== PAINEL_USUARIO) return;
        try {
          // Se o servidor enviou o QR em base64, atualiza a imagem localmente
          if (data.qrDataUrl) {
            var placeholder = document.getElementById('qrPlaceholder');
            try {
              if (qrImage && data.qrDataUrl && data.qrDataUrl !== lastQrData) {
                qrImage.src = data.qrDataUrl; qrImage.style.display = 'block';
                lastQrData = data.qrDataUrl;
              }
              if (placeholder && lastQrData) placeholder.style.display = 'none';
            } catch(e) {}
            // garante que a aba Conexão esteja visível
            try { setActiveTab('tab-sessao'); } catch(e) {}
          }
        } catch (e) {}
        if (typeof atualizarConexaoTab === 'function') atualizarConexaoTab();
        if (typeof atualizarStatus === 'function') atualizarStatus();
      });
      socket.on('novaMensagem', function(data) {
        if (data.usuario && data.usuario !== PAINEL_USUARIO) return;
        if (currentChatWebId && data.chatId === currentChatWebId && typeof carregarMensagensWeb === 'function') carregarMensagensWeb(currentChatWebId);
        if (currentChatId && data.chatId === currentChatId && typeof carregarMensagens === 'function') carregarMensagens(currentChatId, 50);
      });
      socket.on('atualizarStatus', function(data) {
        if (data.usuario && data.usuario !== PAINEL_USUARIO) return;
        var statusMap = { enviado: '✓', entregue: '✓✓', lido: '✓✓' };
        var icone = statusMap[data.status] || '';
        var mid = String(data.messageId || '');
        if (!mid) return;
        try {
          var els = document.querySelectorAll('[data-msg-id]');
          for (var i = 0; i < els.length; i++) {
            if (els[i].getAttribute('data-msg-id') === mid) {
              var tick = els[i].querySelector('.msg-tick');
              if (tick) { tick.textContent = icone; tick.className = 'msg-tick status-' + (data.status || ''); }
              break;
            }
          }
        } catch (_) {}
      });
    }

    function atualizarConexaoTab() {
      fetch('/api/conexao').then(function(r) { return r.json(); }).then(function(d) {
        var infoCard = document.getElementById('conexaoInfoCard');
        var qrCard = document.getElementById('conexaoQrCard');
        if (!infoCard || !qrCard) return;
          if (d.conectado) {
          infoCard.style.display = 'block';
          qrCard.style.display = 'none';
          var numEl = document.getElementById('conexaoNumero');
          var dataEl = document.getElementById('conexaoData');
          var tempoEl = document.getElementById('conexaoTempo');
          if (numEl) numEl.textContent = d.numero || '—';
          if (dataEl) dataEl.textContent = d.dataConexao ? new Date(d.dataConexao).toLocaleString('pt-BR') : '—';
          if (tempoEl) tempoEl.textContent = d.tempoOnline || '—';
        } else {
          infoCard.style.display = 'none';
          qrCard.style.display = 'block';
          // tenta obter QR via API JSON (se disponível) e atualiza a imagem
          try {
            fetch('/qr?json=1').then(function(r) { return r.json(); }).then(function(q) {
              if (q && q.qrDataUrl) {
                var placeholder = document.getElementById('qrPlaceholder');
                if (qrImage) { qrImage.src = q.qrDataUrl; qrImage.style.display = 'block'; }
                if (placeholder) placeholder.style.display = 'none';
              }
            }).catch(function() {});
          } catch(e) {}
          // traz a aba Conexão para destaque quando desconectado
          try { setActiveTab('tab-sessao'); } catch(e) {}
        }
      }).catch(function() {});
    }

    // Variáveis para chat web
    var currentChatWebId = null;

    // Ao abrir a aba Conexão: atualizar info e frame QR
    var tabSessao = document.getElementById('tab-sessao');
    if (tabSessao) {
      var observerModal = new MutationObserver(function() {
        if (tabSessao.classList.contains('active') || tabSessao.style.display !== 'none') {
          try {
            // Atualiza o conteúdo da aba (o próprio atualizarConexaoTab decide
            // se deve carregar o iframe). Não forçamos reload do iframe aqui
            // para evitar refreshs contínuos que causam piscar.
            if (typeof atualizarConexaoTab === 'function') atualizarConexaoTab();
          } catch (e) {}
        }
      });
      observerModal.observe(tabSessao, { attributes: true, attributeFilter: ['class', 'style'] });
      var navItems = document.querySelectorAll('[data-tab="tab-sessao"]');
      navItems.forEach(function(ni) {
        ni.addEventListener('click', function() {
          setTimeout(function() {
            if (typeof atualizarConexaoTab === 'function') atualizarConexaoTab();
          }, 200);
        });
      });
    }
    setInterval(function() {
      var ts = document.getElementById('tab-sessao');
      if (ts && ts.classList.contains('active') && document.getElementById('conexaoInfoCard') && document.getElementById('conexaoInfoCard').style.display !== 'none') {
        fetch('/api/conexao').then(function(r) { return r.json(); }).then(function(d) {
          if (d.conectado && d.tempoOnline) {
            var te = document.getElementById('conexaoTempo');
            if (te) te.textContent = d.tempoOnline;
          }
        }).catch(function() {});
      }
    }, 2000);

    // Carregar contatos via API
    async function carregarContatos() {
      if (!contatosLista) return;
      contatosLista.innerHTML = '<p class="aviso">Carregando contatos...</p>';
      if (btnCarregarContatos) btnCarregarContatos.disabled = true;
      try {
        var r = await fetch('/api/contatos');
        var d = await r.json();
        if (d.erro) {
          contatosLista.innerHTML = '<p class="aviso">Erro: ' + escapeHtml(d.erro) + '</p>';
        } else if (!d.contatos || d.contatos.length === 0) {
          contatosLista.innerHTML = '<p class="aviso">Nenhum contato encontrado.</p>';
        } else {
          // render list with search and copy button
          var html = '';
          html += '<div style="display:flex;gap:0.5rem;margin-bottom:0.5rem;align-items:center;">';
          html += '<input id="contatosBusca" placeholder="Buscar contatos..." style="flex:1;padding:0.5rem;border-radius:8px;border:1px solid var(--border);background:var(--card);color:var(--text);" />';
          html += '<select id="contatosFiltro" style="padding:0.45rem;border-radius:8px;border:1px solid var(--border);background:var(--card);color:var(--text);">';
          html += '<option value="all">Todos</option><option value="individuos">Indivíduos</option><option value="grupos">Grupos</option>';
          html += '</select>';
          html += '</div>';
          html += '<div id="contatosListaItens">';
          d.contatos.forEach(function(c) {
            var nome = escapeHtml(c.pushname || c.nome || c.displayName || c.numero || 'Sem nome');
            var numero = escapeHtml(c.numero || (c.id ? String(c.id).replace('@c.us','').replace('@s.whatsapp.net','') : ''));
            var tipo = c.isGroup ? 'grupo' : 'individuo';
            html += '<div class="conv-item" data-tipo="' + tipo + '" style="display:flex;align-items:center;justify-content:space-between;padding:0.5rem 0;">';
            html += '<div><div style="font-weight:600;">' + nome + '</div><div class="contato-numero">' + numero + '</div></div>';
            html += '<div style="display:flex;gap:0.5rem;align-items:center;"><button class="btn-atualizar btn-copiar" data-numero="' + numero + '">Copiar</button></div>';
            html += '</div>';
          });
          html += '</div>';
          contatosLista.innerHTML = html;
          var itensWrap = document.getElementById('contatosListaItens');
          var buscaEl = document.getElementById('contatosBusca');
          var filtroEl = document.getElementById('contatosFiltro');
          if (itensWrap) {
            itensWrap.querySelectorAll('.btn-copiar').forEach(function(b) {
              b.addEventListener('click', function() {
                var n = this.getAttribute('data-numero') || '';
                navigator.clipboard.writeText(n).then(function() { alert('Número copiado: ' + n); }).catch(function() { alert('Erro ao copiar'); });
              });
            });
          }
          function aplicarFiltro() {
            var q = (buscaEl ? buscaEl.value.toLowerCase() : '');
            var f = (filtroEl ? filtroEl.value : 'all');
            itensWrap.querySelectorAll('.conv-item').forEach(function(el) {
              var tipo = el.getAttribute('data-tipo') || 'individuo';
              var text = el.textContent.toLowerCase();
              var ok = (f === 'all' || (f === 'individuos' && tipo === 'individuo') || (f === 'grupos' && tipo === 'grupo')) && (!q || text.indexOf(q) >= 0);
              el.style.display = ok ? 'flex' : 'none';
            });
          }
          if (buscaEl) buscaEl.addEventListener('input', aplicarFiltro);
          if (filtroEl) filtroEl.addEventListener('change', aplicarFiltro);
        }
      } catch (e) {
        contatosLista.innerHTML = '<p class="aviso">Erro: ' + escapeHtml(e.message) + '</p>';
      }
      if (btnCarregarContatos) btnCarregarContatos.disabled = false;
    }

    if (btnCarregarContatos) btnCarregarContatos.addEventListener('click', function() { carregarContatos(); });

    // Sincronizar mensagens de todas as conversas (chamada ao servidor)
    async function sincronizarTudo() {
      if (!sincronizacaoStatus) return;
      if (btnSincronizarTudo) btnSincronizarTudo.disabled = true;
      sincronizacaoStatus.textContent = 'Sincronizando conversas. Isso pode demorar...';
      try {
        var r = await fetch('/api/sincronizar-todas', { method: 'POST' });
        var d = await r.json();
        if (d.erro) {
          sincronizacaoStatus.textContent = 'Erro: ' + d.erro;
        } else {
          sincronizacaoStatus.textContent = 'Sincronização concluída. Conversas processadas: ' + (d.total || (d.resumo && d.resumo.length) || 0);
        }
      } catch (e) {
        sincronizacaoStatus.textContent = 'Erro: ' + e.message;
      }
      if (btnSincronizarTudo) btnSincronizarTudo.disabled = false;
    }
    if (btnSincronizarTudo) btnSincronizarTudo.addEventListener('click', function() { sincronizarTudo(); });

    on('btnSair', 'click', function() {
      fetch('/api/logout', { method: 'POST' }).then(function() {
        window.location.href = '/login';
      }).catch(function() { window.location.href = '/login'; });
    });
    on('btnCarregarApiKey', 'click', function() {
      fetch('/api/minha-api-key').then(function(r) { return r.json(); }).then(function(d) {
        var el = document.getElementById('apiKeyDisplay');
        var aviso = document.getElementById('apiKeyAviso');
        if (el && aviso) {
          if (d.apiKey) {
            el.value = d.apiKey;
            aviso.textContent = d.nova ? 'Nova API Key gerada! Guarde-a em local seguro.' : '';
          } else {
            el.value = '';
            el.placeholder = d.prefixo ? 'Key existe (prefixo: ' + d.prefixo + ') - clique Gerar nova para ver' : 'Clique em Gerar nova';
          }
          aviso.style.display = aviso.textContent ? 'block' : 'none';
        }
      }).catch(function(e) { alert('Erro: ' + (e.message || 'Desconhecido')); });
    });
    on('btnGerarApiKey', 'click', function() {
      if (!confirm('Gerar nova API Key? A antiga deixará de funcionar.')) return;
      fetch('/api/gerar-api-key', { method: 'POST' }).then(function(r) { return r.json(); }).then(function(d) {
        var el = document.getElementById('apiKeyDisplay');
        var aviso = document.getElementById('apiKeyAviso');
        if (el && aviso && d.apiKey) {
          el.value = d.apiKey;
          aviso.textContent = 'Nova API Key gerada! Guarde-a em local seguro. A anterior foi invalidada.';
          aviso.style.display = 'block';
        }
      }).catch(function(e) { alert('Erro: ' + (e.message || 'Desconhecido')); });
    });
    on('btnDesconectar', 'click', function() {
      var btn = this;
      if (!confirm('Desconectar o WhatsApp? Será preciso escanear o QR Code de novo.')) return;
      btn.disabled = true;
      btn.textContent = 'Desconectando...';
      fetch('/desconectar', { method: 'POST' }).then(function(r) { return r.json(); }).then(function(d) {
        alert(d.mensagem || 'Desconectado!');
        // após desconectar, solicita o QR via JSON e atualiza a imagem
        try {
          fetch('/qr?json=1').then(function(r) { return r.json(); }).then(function(q) {
            if (q && q.qrDataUrl) {
              var placeholder = document.getElementById('qrPlaceholder');
              if (qrImage) { qrImage.src = q.qrDataUrl; qrImage.style.display = 'block'; }
              if (placeholder) placeholder.style.display = 'none';
            }
          }).catch(function() {});
        } catch (e) {}
        atualizarStatus();
      }).catch(function(e) {
        showErro('Erro ao desconectar', e.message);
      }).finally(function() {
        btn.disabled = false;
        btn.textContent = 'Desconectar WhatsApp';
      });
    });

    var formCsv = document.getElementById('formCsv');
    if (formCsv) formCsv.addEventListener('submit', async function(e) {
      e.preventDefault();
      var msg = (document.getElementById('mensagemCsv').value || '').trim();
      var arq = document.getElementById('arquivoCsv').files[0];
      if (!msg || !arq) { alert('Selecione o arquivo e digite a mensagem.'); return; }
      var fd = new FormData();
      fd.append('mensagem', msg);
      fd.append('arquivo', arq);
      try {
        var r = await fetch('/enviar-csv', { method: 'POST', body: fd });
        var d = await r.json();
        alert(d.sucesso ? 'Enviado para ' + d.enviados + ' número(s)!' : 'Enviado: ' + d.enviados + ', Falhas: ' + d.erros);
        document.getElementById('formCsv').reset();
      } catch (e) { showErro('Erro no envio CSV', e.message); }
    });
    var formAgendar = document.getElementById('formAgendar');
    if (formAgendar) formAgendar.addEventListener('submit', async function(e) {
      e.preventDefault();
      var dt = document.getElementById('dataAgendar').value;
      var nums = (document.getElementById('numerosAgendar').value || '').split(',').map(function(n) { return n.trim().replace(/[^0-9]/g, ''); }).filter(function(n) { return n.length >= 10; });
      var msg = (document.getElementById('mensagemAgendar').value || '').trim();
      if (!dt || nums.length === 0 || !msg) { alert('Preencha data, números e mensagem.'); return; }
      try {
        var r = await fetch('/api/agendar', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ dataHora: dt, numeros: nums, mensagem: msg }) });
        var d = await r.json();
        alert(d.sucesso ? 'Agendado para ' + new Date(dt).toLocaleString('pt-BR') : d.erro);
        document.getElementById('formAgendar').reset();
      } catch (e) { showErro('Erro ao agendar', e.message); }
    });

    // Função para carregar histórico
    function carregarHistorico() {
      fetch('/api/historico').then(function(r) { return r.json(); }).then(function(d) {
        var el = document.getElementById('listaHistorico');
        if (!el) return;
        if (!d.historico || d.historico.length === 0) { el.innerHTML = '<p class="aviso">Nenhum envio no histórico.</p>'; return; }
        el.innerHTML = d.historico.map(function(h) {
          var d2 = new Date(h.data);
          return '<div class="hist-item"><div><strong>' + d2.toLocaleString('pt-BR') + '</strong> - ' + (h.numeros ? h.numeros.length : 0) + ' número(s)</div><div class="hist-msg">' + escapeHtml(h.mensagem || '') + '</div></div>';
        }).join('');
      }).catch(function(e) { showErro('Erro ao carregar histórico', e.message); document.getElementById('listaHistorico').innerHTML = '<p class="aviso">Erro ao carregar.</p>'; });
    }

    var btnHist = document.getElementById('btnAtualizarHistorico');

    var buscaConv = document.getElementById('buscaConversas');
    if (buscaConv) buscaConv.addEventListener('input', function() {
      var q = this.value.toLowerCase();
      document.querySelectorAll('#listaConversas .conv-item, #listaGrupos .conv-item').forEach(function(el) {
        var nome = (el.getAttribute('data-chat-nome') || '').toLowerCase();
        var msg = (el.querySelector('.conv-msg') ? el.querySelector('.conv-msg').textContent : '').toLowerCase();
        el.style.display = (!q || nome.indexOf(q) >= 0 || msg.indexOf(q) >= 0) ? '' : 'none';
      });
    });
    var buscaGrp = document.getElementById('buscaGrupos');
    if (buscaGrp) buscaGrp.addEventListener('input', function() {
      var q = this.value.toLowerCase();
      document.querySelectorAll('#listaGruposContatos .grupo-card').forEach(function(el) {
        var nome = (el.querySelector('.grupo-card-nome') ? el.querySelector('.grupo-card-nome').textContent : '').toLowerCase();
        el.style.display = (!q || nome.indexOf(q) >= 0) ? '' : 'none';
      });
    });

    if (form) form.onsubmit = async function(e) {
      e.preventDefault();
      if (resultado) resultado.style.display = 'none';
      if (btn) btn.disabled = true;
      var numero = document.getElementById('numero').value.trim();
      var mensagem = document.getElementById('mensagem').value.trim();
      var inputFoto = document.getElementById('foto');
      var temFoto = inputFoto.files && inputFoto.files[0];
      try {
        var url = temFoto ? '/enviar-com-foto' : '/enviar';
        var r;
        if (temFoto) {
          var formData = new FormData();
          formData.append('numero', numero);
          formData.append('mensagem', mensagem);
          formData.append('foto', inputFoto.files[0]);
          r = await fetch(url, { method: 'POST', body: formData });
        } else {
          r = await fetch(url, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ numero: numero, mensagem: mensagem })
          });
        }
        var data = await r.json();
        resultado.style.display = 'block';
        resultado.className = data.sucesso ? 'sucesso' : 'erro';
        resultado.textContent = data.sucesso ? (data.mensagem || 'Enviado!') : (data.erro || 'Erro ao enviar.');
        if (!data.sucesso && data.erro) showErro('Erro ao enviar', data.erro);
      } catch (err) {
        if (resultado) { resultado.style.display = 'block'; resultado.className = 'erro'; resultado.textContent = 'Erro: ' + err.message; }
        showErro('Erro ao enviar mensagem', err.message);
      }
      if (btn) btn.disabled = false;
    };

    var currentChatId = null;

    function renderConvItem(c, mostrarGrupoLabel) {
      var ini = (c.nome || '?').trim().charAt(0).toUpperCase();
      var badge = c.naoLidas > 0 ? '<span class="conv-badge">' + c.naoLidas + '</span>' : '';
      var nomeHtml = escapeHtml(c.nome) + (mostrarGrupoLabel && c.isGroup ? ' <small>(grupo)</small>' : '');
      // Não usamos onerror inline para evitar problemas de parsing/injeção; anexamos handler depois
      var avatarHtml = c.foto
        ? '<div class="conv-avatar"><img src="' + escapeHtml(c.foto) + '" alt="" /><span class="conv-inicial" style="display:none">' + ini + '</span></div>'
        : '<div class="conv-avatar"><span class="conv-inicial">' + ini + '</span></div>';
      if (c.isGroup && c.foto) {
        // destaque visual para grupos com foto: adiciona borda leve
        avatarHtml = avatarHtml.replace('class="conv-avatar"', 'class="conv-avatar" style="box-shadow:0 2px 8px rgba(0,0,0,0.12);border:2px solid rgba(255,255,255,0.03);"');
      }
      return '<div class="conv-item" data-chat-id="' + escapeHtml(c.id) + '" data-chat-nome="' + escapeHtml(c.nome) + '" role="button" tabindex="0">' + avatarHtml + '<div class="conv-body"><div class="conv-nome">' + nomeHtml + '</div><div class="conv-msg">' + escapeHtml(c.ultimaMensagem) + '</div></div><div class="conv-meta"><div class="conv-hora">' + escapeHtml(c.hora) + '</div>' + badge + '</div></div>';
    }

    function bindConvItems(container) {
      if (!container) return;
      container.querySelectorAll('.conv-item').forEach(function(item) {
        item.addEventListener('click', function() {
          var id = this.getAttribute('data-chat-id');
          var nome = this.getAttribute('data-chat-nome');
          if (id) abrirConversa(id, nome);
        });
        // Anexa handler de erro para a imagem (substitui por inicial quando falhar)
        try {
          var img = item.querySelector('.conv-avatar img');
          if (img) {
            img.onerror = function() {
              this.style.display = 'none';
              var s = this.nextElementSibling;
              if (s) s.style.display = 'flex';
            };
          }
        } catch (e) { /* silencioso */ }
      });
    }

    function renderConversas(conversas) {
      var elIndividuais = document.getElementById('listaConversas');
      var elGrupos = document.getElementById('listaGrupos');
      if (!conversas || conversas.length === 0) {
        elIndividuais.innerHTML = '<p class="aviso">Nenhuma conversa ou WhatsApp não conectado.</p>';
        elGrupos.innerHTML = '';
        return;
      }
      var individuais = conversas.filter(function(c) { return !c.isGroup; });
      var grupos = conversas.filter(function(c) { return c.isGroup; });
      elIndividuais.innerHTML = individuais.length === 0 ? '<p class="aviso">Nenhuma conversa individual.</p>' : individuais.map(function(c) { return renderConvItem(c, false); }).join('');
      elGrupos.innerHTML = grupos.length === 0 ? '<p class="aviso">Nenhum grupo.</p>' : grupos.map(function(c) { return renderConvItem(c, false); }).join('');
      bindConvItems(elIndividuais);
      bindConvItems(elGrupos);
    }

    function abrirConversa(chatId, chatNome) {
      currentChatId = chatId;
      document.getElementById('chatNomeTitulo').textContent = chatNome || 'Conversa';
      document.getElementById('conversasListaView').style.display = 'none';
      document.getElementById('conversaChatView').classList.add('active');
      document.getElementById('listaMensagens').innerHTML = '<p class="aviso">Carregando...</p>';
      carregarMensagens(chatId, 50);
    }

    function carregarMensagens(chatId, limit) {
      fetch('/api/conversas/' + encodeURIComponent(chatId) + '/mensagens?limit=' + (limit || 50))
        .then(function(r) { return r.json(); })
        .then(function(data) {
          var el = document.getElementById('listaMensagens');
          if (data.erro) { el.innerHTML = '<p class="aviso">' + escapeHtml(data.erro) + '</p>'; return; }
          var msgs = data.mensagens || [];
          if (msgs.length === 0) { el.innerHTML = '<p class="aviso">Nenhuma mensagem nesta conversa.</p>'; return; }
          el.innerHTML = msgs.map(function(m) {
            var cls = m.fromMe ? 'msg-item fromMe' : 'msg-item fromThem';
            var tick = m.fromMe ? '<span class="msg-tick status-' + (m.status || '') + '">' + (m.status === 'lido' ? '✓✓' : m.status === 'entregue' ? '✓✓' : m.status === 'enviado' ? '✓' : '') + '</span>' : '';
            return '<div class="' + cls + '" data-msg-id="' + escapeHtml(m.id || '') + '"><div>' + escapeHtml(m.body) + '</div><div class="msg-row"><span class="msg-hora">' + escapeHtml(m.hora) + '</span>' + tick + '</div></div>';
          }).join('');
          el.scrollTop = el.scrollHeight;
        })
        .catch(function(e) {
          document.getElementById('listaMensagens').innerHTML = '<p class="aviso">Erro: ' + escapeHtml(e.message) + '</p>';
        });
    }

    on('btnVoltarConversas', 'click', function() {
      var cv = document.getElementById('conversaChatView'), lv = document.getElementById('conversasListaView');
      if (cv) cv.classList.remove('active');
      if (lv) lv.style.display = 'block';
      currentChatId = null;
    });

    on('btnSincronizarAntigas', 'click', function() {
      if (!currentChatId) return;
      var btn = this;
      btn.disabled = true;
      btn.textContent = 'Sincronizando...';
      var limit = 300;
      fetch('/api/conversas/' + encodeURIComponent(currentChatId) + '/mensagens?limit=' + limit)
        .then(function(r) { return r.json(); })
        .then(function(data) {
          var el = document.getElementById('listaMensagens');
          if (data.erro) { el.innerHTML = '<p class="aviso">' + escapeHtml(data.erro) + '</p>'; return; }
          var msgs = data.mensagens || [];
          el.innerHTML = msgs.length === 0 ? '<p class="aviso">Nenhuma mensagem.</p>' : msgs.map(function(m) {
            var cls = m.fromMe ? 'msg-item fromMe' : 'msg-item fromThem';
            var tick = m.fromMe ? '<span class="msg-tick status-' + (m.status || '') + '">' + (m.status === 'lido' ? '✓✓' : m.status === 'entregue' ? '✓✓' : m.status === 'enviado' ? '✓' : '') + '</span>' : '';
            return '<div class="' + cls + '" data-msg-id="' + escapeHtml(m.id || '') + '"><div>' + escapeHtml(m.body) + '</div><div class="msg-row"><span class="msg-hora">' + escapeHtml(m.hora) + '</span>' + tick + '</div></div>';
          }).join('');
          el.scrollTop = el.scrollHeight;
        })
        .catch(function(e) { document.getElementById('listaMensagens').innerHTML = '<p class="aviso">Erro: ' + escapeHtml(e.message) + '</p>'; })
        .finally(function() { btn.disabled = false; btn.textContent = 'Carregar mais mensagens (até 200)'; });
    });

    on('btnAtualizarConversas', 'click', async function() {
      var btn = this;
      btn.disabled = true;
      btn.textContent = 'Carregando...';
      try {
        var r = await fetch('/api/conversas');
        var data = await r.json();
        if (data.erro) { document.getElementById('listaConversas').innerHTML = '<p class="aviso">' + escapeHtml(data.erro) + '</p>'; }
        else { renderConversas(data.conversas); }
      } catch (e) { document.getElementById('listaConversas').innerHTML = '<p class="aviso">Erro: ' + escapeHtml(e.message) + '</p>'; }
      btn.disabled = false;
      btn.textContent = 'Atualizar lista';
    });

    var gruposCache = [];
    var grupoSelecionadoContatos = [];

    function renderGruposList(grupos) {
      gruposCache = grupos || [];
      var el = document.getElementById('listaGruposContatos');
      if (!grupos || grupos.length === 0) { el.innerHTML = '<p class="aviso">Nenhum grupo ou WhatsApp não conectado.</p>'; return; }
      el.innerHTML = grupos.map(function(g) {
        var ini = (g.nome || 'G').trim().charAt(0).toUpperCase();
        var qtd = (g.contatos || []).length;
        var avatarHtml = g.foto ? '<div class="grupo-card-avatar" style="overflow:hidden;"><img src="' + escapeHtml(g.foto) + '" alt="" style="width:100%;height:100%;object-fit:cover;display:block;border-radius:50%;"/></div>' : '<div class="grupo-card-avatar">' + ini + '</div>';
        return '<div class="grupo-card" data-grupo-id="' + escapeHtml(g.id) + '" data-grupo-nome="' + escapeHtml(g.nome) + '">' + avatarHtml + '<div class="grupo-card-body"><div class="grupo-card-nome">' + escapeHtml(g.nome) + '</div><div class="grupo-card-count">' + qtd + ' participante(s)</div></div></div>';
      }).join('');
      el.querySelectorAll('.grupo-card').forEach(function(card) {
        card.addEventListener('click', function() {
          var id = this.getAttribute('data-grupo-id');
          var nome = this.getAttribute('data-grupo-nome');
          var g = gruposCache.find(function(x) { return x.id === id; });
          if (g && g.contatos) {
            grupoSelecionadoContatos = g.contatos;
            document.getElementById('grupoDetailNome').textContent = nome || 'Grupo';
            document.getElementById('contatosGruposListView').style.display = 'none';
            document.getElementById('contatosGrupoDetailView').classList.add('active');
            document.getElementById('mensagemGrupoWrap').style.display = 'none';
            var listEl = document.getElementById('listaContatosGrupo');
            listEl.innerHTML = grupoSelecionadoContatos.map(function(c) {
              return '<div class="contato-item"><div><div class="conv-nome">' + escapeHtml(c.nome || c.numero) + '</div><div class="contato-numero">' + escapeHtml(c.numero) + '</div></div></div>';
            }).join('');
          }
        });
      });
    }

    on('btnAtualizarGrupos', 'click', async function() {
      var btn = this;
      btn.disabled = true;
      btn.textContent = 'Carregando...';
      try {
        var r = await fetch('/api/grupos');
        var data = await r.json();
        if (data.erro) { document.getElementById('listaGruposContatos').innerHTML = '<p class="aviso">' + escapeHtml(data.erro) + '</p>'; }
        else { renderGruposList(data.grupos); }
      } catch (e) { document.getElementById('listaGruposContatos').innerHTML = '<p class="aviso">Erro: ' + escapeHtml(e.message) + '</p>'; }
      btn.disabled = false;
      btn.textContent = 'Atualizar lista de grupos';
    });

    on('btnVoltarGrupos', 'click', function() {
      var dv = document.getElementById('contatosGrupoDetailView'), lv = document.getElementById('contatosGruposListView');
      if (dv) dv.classList.remove('active');
      if (lv) lv.style.display = 'block';
    });

    on('btnCopiarNumerosGrupo', 'click', function() {
      if (grupoSelecionadoContatos.length === 0) { alert('Selecione um grupo primeiro.'); return; }
      var nums = grupoSelecionadoContatos.map(function(c) { return c.numero; }).join('\\n');
      navigator.clipboard.writeText(nums).then(function() { alert('Números copiados: ' + grupoSelecionadoContatos.length); }).catch(function() { alert('Copie manualmente.'); });
    });

    on('btnEnviarTodosGrupo', 'click', function() {
      var wrap = document.getElementById('mensagemGrupoWrap');
      if (wrap) wrap.style.display = wrap.style.display === 'none' ? 'block' : 'none';
    });

    on('btnConfirmarEnviarGrupo', 'click', async function() {
      var msg = (document.getElementById('mensagemGrupo').value || '').trim();
      if (!msg) { alert('Digite a mensagem.'); return; }
      if (grupoSelecionadoContatos.length === 0) { alert('Nenhum contato no grupo.'); return; }
      var btn = this;
      btn.disabled = true;
      try {
        var r = await fetch('/enviar-varios', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ numeros: grupoSelecionadoContatos.map(function(c) { return c.numero; }), mensagem: msg })
        });
        var data = await r.json();
        alert(data.mensagem || (data.sucesso ? 'Enviado!' : data.erro));
        document.getElementById('mensagemGrupoWrap').style.display = 'none';
        document.getElementById('mensagemGrupo').value = '';
      } catch (e) { showErro('Erro ao enviar para grupo', e.message); }
      btn.disabled = false;
    });

    // QR refresh: removido reload periódico para evitar piscar.
    // O QR será recarregado quando recebermos o evento 'conexaoAtualizada' via socket
    // ou quando o usuário abrir a aba (observer + atualizarConexaoTab cuidam disso).

    // ===================== Chat Web Functions =====================
    async function carregarConversasWeb() {
      var el = document.getElementById('listaConversasWeb');
      if (!el) return;
      el.innerHTML = '<p class="aviso">Carregando conversas...</p>';
      var btn = document.getElementById('btnAtualizarChatWeb');
      if (btn) btn.disabled = true;
      try {
        var r = await fetch('/api/conversas');
        var d = await r.json();
        if (d.erro) { el.innerHTML = '<p class="aviso">' + escapeHtml(d.erro) + '</p>'; }
        else if (!d.conversas || d.conversas.length === 0) { el.innerHTML = '<p class="aviso">Nenhuma conversa.</p>'; }
        else {
          el.innerHTML = d.conversas.map(function(c) {
            var ini = (c.nome || '?').charAt(0).toUpperCase();
            var avatarHtml = c.foto
              ? '<div class="conv-avatar" style="width:48px;height:48px;"><img src="' + escapeHtml(c.foto) + '" alt="" style="width:100%;height:100%;object-fit:cover;" /></div>'
              : '<div class="conv-avatar" style="width:48px;height:48px;background:var(--accent);display:flex;align-items:center;justify-content:center;color:#fff;font-weight:700;">' + ini + '</div>';
            return '<div class="conv-item" data-chat-id="' + escapeHtml(c.id) + '" style="cursor:pointer;padding:0.75rem;">' + avatarHtml + 
              '<div style="flex:1;margin-left:0.75rem;"><div style="font-weight:600;">' + escapeHtml(c.nome) + '</div>' +
              '<div style="font-size:0.85rem;color:var(--text-muted);" class="conv-msg">' + escapeHtml((c.ultimaMensagem || '').substring(0, 50)) + '</div></div>' +
              '<div style="text-align:right;font-size:0.8rem;color:var(--text-muted);">' + escapeHtml(c.hora) + '</div></div>';
          }).join('');
          el.querySelectorAll('.conv-item').forEach(function(item) {
            item.addEventListener('click', function() {
              var id = this.getAttribute('data-chat-id');
              if (id) abrirChatWeb(id, this.querySelector('div > div:nth-child(2) > div:first-child').textContent);
            });
          });
        }
      } catch (e) { el.innerHTML = '<p class="aviso">Erro: ' + escapeHtml(e.message) + '</p>'; }
      if (btn) btn.disabled = false;
    }

    function abrirChatWeb(chatId, chatNome) {
      currentChatWebId = chatId;
      document.getElementById('chatWebNome').textContent = chatNome || 'Conversa';
      document.getElementById('listaConversasWeb').parentElement.style.display = 'none';
      document.getElementById('chatWebDetailView').style.display = 'block';
      document.getElementById('listaMensagensWeb').innerHTML = '<p class="aviso">Carregando...</p>';
      carregarMensagensWeb(chatId);
    }

    function carregarMensagensWeb(chatId) {
      fetch('/api/conversas/' + encodeURIComponent(chatId) + '/mensagens?limit=50')
        .then(function(r) { return r.json(); })
        .then(function(d) {
          var el = document.getElementById('listaMensagensWeb');
          if (d.erro) { el.innerHTML = '<p class="aviso">' + escapeHtml(d.erro) + '</p>'; }
          else if (!d.mensagens || d.mensagens.length === 0) { el.innerHTML = '<p class="aviso">Nenhuma mensagem.</p>'; }
          else {
            el.innerHTML = d.mensagens.map(function(m) {
              var cls = m.fromMe ? 'msg-item fromMe' : 'msg-item fromThem';
              var tick = m.fromMe ? '<span class="msg-tick status-' + (m.status || '') + '">' + (m.status === 'lido' ? '✓✓' : m.status === 'entregue' ? '✓✓' : m.status === 'enviado' ? '✓' : '') + '</span>' : '';
              return '<div class="' + cls + '" data-msg-id="' + escapeHtml(m.id || '') + '"><div>' + escapeHtml(m.body) + '</div><div class="msg-row"><span class="msg-hora">' + escapeHtml(m.hora) + '</span>' + tick + '</div></div>';
            }).join('');
            el.scrollTop = el.scrollHeight;
          }
        })
        .catch(function(e) { document.getElementById('listaMensagensWeb').innerHTML = '<p class="aviso">Erro: ' + escapeHtml(e.message) + '</p>'; });
    }

    on('btnAtualizarChatWeb', 'click', carregarConversasWeb);
    on('btnVoltarChatWeb', 'click', function() {
      document.getElementById('chatWebDetailView').style.display = 'none';
      document.getElementById('listaConversasWeb').parentElement.style.display = 'block';
      currentChatWebId = null;
    });

    var formEnviarChatWeb = document.getElementById('formEnviarChatWeb');
    if (formEnviarChatWeb) {
      var inputArquivo = document.getElementById('arquivoChatWeb');
      var btnAnexar = document.getElementById('btnAnexarChatWeb');
      formEnviarChatWeb.addEventListener('submit', async function(e) {
        e.preventDefault();
        if (!currentChatWebId) return;
        var msg = (document.getElementById('mensagemChatWeb').value || '').trim();
        var arq = inputArquivo && inputArquivo.files && inputArquivo.files[0];
        if (!msg && !arq) return;
        var btn = this.querySelector('button[type="submit"]');
        if (btn) btn.disabled = true;
        try {
          var numero = currentChatWebId.replace('@c.us','').replace('@s.whatsapp.net','');
          var d;
          if (arq) {
            var fd = new FormData();
            fd.append('numero', numero);
            fd.append('mensagem', msg);
            fd.append('foto', arq);
            var r = await fetch('/enviar-com-foto', { method: 'POST', body: fd });
            d = await r.json();
          } else {
            var r = await fetch('/enviar', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ numero: numero, mensagem: msg })
            });
            d = await r.json();
          }
          if (d.sucesso) {
            document.getElementById('mensagemChatWeb').value = '';
            if (inputArquivo) inputArquivo.value = '';
            carregarMensagensWeb(currentChatWebId);
          } else {
            alert('Erro: ' + (d.erro || 'Desconhecido'));
          }
        } catch (err) {
          alert('Erro ao enviar: ' + err.message);
        }
        if (btn) btn.disabled = false;
      });
      if (btnAnexar && inputArquivo) {
        btnAnexar.onclick = function(e) {
          e.preventDefault();
          inputArquivo.click();
        };
      }
      var textarea = document.getElementById('mensagemChatWeb');
      if (textarea) {
        textarea.addEventListener('keydown', function(e) {
          if (e.key === 'Enter' && !e.shiftKey) {
            e.preventDefault();
            formEnviarChatWeb.dispatchEvent(new Event('submit'));
          }
        });
      }
    }

    // Fallback: polling a cada 15s (Socket.io envia em tempo real)
    setInterval(function() {
      var det = document.getElementById('chatWebDetailView');
      if (det && det.style.display !== 'none' && currentChatWebId) {
        carregarMensagensWeb(currentChatWebId);
      }
    }, 15000);

    var buscaChatWeb = document.getElementById('buscaChatWeb');
    if (buscaChatWeb) {
      buscaChatWeb.addEventListener('input', function() {
        var q = this.value.toLowerCase();
        document.querySelectorAll('#listaConversasWeb .conv-item').forEach(function(el) {
          var text = el.textContent.toLowerCase();
          el.style.display = (!q || text.indexOf(q) >= 0) ? '' : 'none';
        });
      });
    }

    // Carrega conversas web na primeira abertura da aba
    var navChatWeb = document.querySelector('[data-tab="tab-chat-web"]');
    if (navChatWeb) {
      navChatWeb.addEventListener('click', function() { setTimeout(carregarConversasWeb, 200); });
    }

    // ===================== Auto-load nas abas =====================
    // Carrega conversas quando abre aba
    var navConversas = document.querySelector('[data-tab="tab-conversas"]');
    if (navConversas) {
      navConversas.addEventListener('click', function() {
        setTimeout(function() {
          var r = fetch('/api/conversas').then(function(r) { return r.json(); }).then(function(d) {
            if (!d.erro) renderConversas(d.conversas);
          }).catch(function() {});
        }, 200);
      });
    }

    // Carrega grupos quando abre aba
    var navGrupos = document.querySelector('[data-tab="tab-contatos"]');
    if (navGrupos) {
      navGrupos.addEventListener('click', function() {
        setTimeout(function() {
          fetch('/api/grupos').then(function(r) { return r.json(); }).then(function(d) {
            if (!d.erro) renderGruposList(d.grupos);
          }).catch(function() {}); 
        }, 200);
      });
    }

    // Carrega histórico quando abre aba
    var navHistorico = document.querySelector('[data-tab="tab-historico"]');
    if (navHistorico) {
      navHistorico.addEventListener('click', function() {
        setTimeout(function() { carregarHistorico(); }, 200);
      });
    }

    // ===================== Chatbot =====================
    var botMessages = [];
    var formChatbot = document.getElementById('formChatbot');
    var inputChatbot = document.getElementById('inputChatbot');
    var btnEnviarChatbot = document.getElementById('btnEnviarChatbot');
    var chatbotMessages = document.getElementById('chatbotMessages');

    function addChatbotMessage(text, isBot) {
      if (!chatbotMessages) return;
      var div = document.createElement('div');
      div.style.padding = '0.75rem';
      div.style.borderRadius = '0.5rem';
      div.style.maxWidth = '80%';
      if (isBot) {
        div.style.background = 'var(--message-bg-received)';
        div.style.color = 'var(--text-secondary)';
      } else {
        div.style.background = 'var(--accent)';
        div.style.color = '#fff';
        div.style.marginLeft = 'auto';
      }
      div.style.fontSize = '0.9rem';
      div.textContent = text;
      chatbotMessages.appendChild(div);
      chatbotMessages.scrollTop = chatbotMessages.scrollHeight;
    }

    function responderChatbot(mensagem) {
      // Simples bot com respostas pré-definidas
      var msg = mensagem.toLowerCase();
      if (msg.indexOf('olá') >= 0 || msg.indexOf('oi') >= 0) return 'Olá! Como posso ajudá-lo?';
      if (msg.indexOf('preço') >= 0 || msg.indexOf('valor') >= 0) return 'Confira nossa tabela de preços no site. Posso ajudar com mais algo?';
      if (msg.indexOf('contato') >= 0 || msg.indexOf('telefone') >= 0) return 'Entre em contato conosco através do WhatsApp ou email. Deseja transferir para um agente?';
      if (msg.indexOf('agente') >= 0 || msg.indexOf('humano') >= 0) return 'Transferindo para um agente. Um momento...';
      if (msg.indexOf('horário') >= 0 || msg.indexOf('funcionamento') >= 0) return 'Nosso horário é de segunda a sexta, 9h às 18h.';
      if (msg.indexOf('obrigado') >= 0 || msg.indexOf('valeu') >= 0) return 'De nada! Estamos aqui para ajudar.';
      return 'Desculpe, não entendi. Você poderia reformular sua pergunta ou falar com um agente?';
    }

    if (formChatbot) {
      formChatbot.addEventListener('submit', function(e) {
        e.preventDefault();
        if (!inputChatbot) return;
        var texto = inputChatbot.value.trim();
        if (!texto) return;
        addChatbotMessage(texto, false);
        inputChatbot.value = '';
        setTimeout(function() {
          var resposta = responderChatbot(texto);
          addChatbotMessage(resposta, true);
        }, 500);
      });
    }

    if (btnEnviarChatbot) {
      btnEnviarChatbot.addEventListener('click', function() {
        if (formChatbot) formChatbot.dispatchEvent(new Event('submit'));
      });
    }

    // ===================== Carregamento inicial =====================
    var tabCarregamento = document.getElementById('tab-carregamento');
    var carregamentoStatus = document.getElementById('carregamentoStatus');
    var carregamentoProgress = document.getElementById('carregamentoProgress');

    function atualizarProgresso(pct) {
      if (carregamentoProgress) carregamentoProgress.style.width = pct + '%';
    }

    function inicializarAplicacao() {
      if (!tabCarregamento || !tabCarregamento.classList.contains('active')) return;
      // Só espera Status + Histórico (rápidos). Conversas/Contatos/Grupos carregam ao abrir cada aba.
      var tarefasRapidas = [
        { nome: 'Status', fn: atualizarStatus },
        { nome: 'Histórico', fn: carregarHistorico }
      ];
      var concluidas = 0;
      var total = tarefasRapidas.length;

      tarefasRapidas.forEach(function(tarefa) {
        Promise.resolve().then(function() {
          if (carregamentoStatus) carregamentoStatus.textContent = tarefa.nome + '...';
          return tarefa.fn();
        }).then(function() {
          concluidas++;
          atualizarProgresso((concluidas / total) * 100);
          if (concluidas === total) {
            setTimeout(function() {
              if (statusSincronizacao) {
                statusSincronizacao.classList.add('status-saindo');
                setTimeout(function() {
                  if (statusSincronizacao) statusSincronizacao.style.display = 'none';
                }, 500);
              }
              var allNav = document.querySelectorAll('.nav-item');
              for (var i = 0; i < allNav.length; i++) {
                allNav[i].classList.remove('active');
                if (allNav[i].getAttribute('data-tab') === 'tab-enviar') {
                  allNav[i].classList.add('active');
                  break;
                }
              }
              var allPanes = document.querySelectorAll('.tab-pane');
              for (var j = 0; j < allPanes.length; j++) allPanes[j].classList.remove('active');
              var enviarPane = document.getElementById('tab-enviar');
              if (enviarPane) enviarPane.classList.add('active');
              if (carregamentoStatus) carregamentoStatus.textContent = 'Pronto!';
              try { showInfo('Painel pronto', 'Use o menu para acessar Conversas, Chat Web, etc.'); } catch(e) {}
            }, 300);
          }
        }).catch(function() {
          concluidas++;
          atualizarProgresso((concluidas / total) * 100);
        });
      });
    }

    // Inicia carregamento automaticamente (mostra painel em ~2 segundos)
    setTimeout(function() { inicializarAplicacao(); }, 300);
    // Controle de categorias na aba Enviar
    function selecionarCategoria(cat) {
      var btns = document.querySelectorAll('#envioCategorias .category-btn');
      btns.forEach(function(b){ if (b.getAttribute('data-cat') === cat) { b.style.borderColor = 'var(--accent)'; b.style.boxShadow = '0 2px 10px rgba(0,0,0,0.08)'; } else { b.style.borderColor=''; b.style.boxShadow=''; } });
      var fEnviar = document.getElementById('formEnviar');
      var fCsv = document.getElementById('formCsv');
      var fAg = document.getElementById('formAgendar');
      if (fEnviar) fEnviar.style.display = (cat === 'simples') ? 'block' : 'none';
      if (fCsv) fCsv.style.display = (cat === 'massa') ? 'block' : 'none';
      if (fAg) fAg.style.display = (cat === 'agendar') ? 'block' : 'none';
    }
    var catBtns = document.querySelectorAll('#envioCategorias .category-btn');
    catBtns.forEach(function(b){ b.addEventListener('click', function(){ selecionarCategoria(b.getAttribute('data-cat')); }); });
    // Inicializa com a categoria simples visível
    selecionarCategoria('simples');
    }
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', initPainel);
    } else {
      initPainel();
    }
  </script>
</body>
</html>
  `);
});

/**
 * POST /enviar
 * Envia uma mensagem de texto para um ou mais números.
 * Body: { "numero": "5511999999999" ou "5511999999999,5521988888888", "mensagem": "Olá!" }
 */
app.post('/enviar', async (req, res) => {
  const cliente = getCliente(req.usuario);
  const estado = getEstadoCliente(req.usuario);
  if (!estado || !estado.conectado || !cliente) {
    return res.status(503).json({
      sucesso: false,
      erro: 'WhatsApp não está conectado. Conecte na aba Conexão.'
    });
  }

  const { numero, mensagem } = req.body;
  if (!numero || !mensagem) {
    return res.status(400).json({
      sucesso: false,
      erro: 'Envie "numero" e "mensagem". Use um número por vez (ex: 558399021198) ou vários separados por vírgula.'
    });
  }

  // Suporta vários números separados por vírgula
  const numeros = numero.split(',').map(n => n.trim().replace(/\D/g, '')).filter(n => n.length >= 10);
  if (numeros.length === 0) {
    return res.status(400).json({
      sucesso: false,
      erro: 'Número inválido. Use formato: 558399021198 (DDI + DDD + número, sem vírgula no meio do número).'
    });
  }

  const erros = [];
  const enviados = [];

  for (const num of numeros) {
    const numeroFormatado = num + '@c.us';
    try {
      await cliente.sendMessage(numeroFormatado, mensagem);
      enviados.push(num);
    } catch (err) {
      const msgErro = (err && err.message) ? String(err.message) : String(err);
      erros.push(num + ': ' + msgErro);
    }
  }

  if (erros.length === 0) {
    historico.unshift({ data: new Date().toISOString(), numeros: enviados, mensagem: mensagem.substring(0, 100), tipo: 'texto' });
    if (historico.length > LOG_MAX) historico.pop();
    addLog('info', 'Enviado para ' + enviados.length + ' número(s)');
    return res.json({ sucesso: true, mensagem: 'Mensagem enviada para ' + enviados.length + ' número(s).' });
  }
  if (enviados.length > 0) {
    historico.unshift({ data: new Date().toISOString(), numeros: enviados, erros: erros.length, tipo: 'texto' });
    if (historico.length > LOG_MAX) historico.pop();
    return res.json({
      sucesso: false,
      enviados,
      erro: 'Enviado para alguns, falhou em outros: ' + erros.join('; ')
    });
  }
  addLog('erro', 'Falha ao enviar: ' + erros.join('; '));
  res.status(500).json({
    sucesso: false,
    erro: 'Falha ao enviar: ' + erros.join('; ')
  });
});

/**
 * POST /enviar-varios
 * Envia a mesma mensagem para uma lista de números. Body: { "numeros": ["558399021198", ...], "mensagem": "..." }
 */
app.post('/enviar-varios', async (req, res) => {
  const cliente = getCliente(req.usuario);
  const estado = getEstadoCliente(req.usuario);
  if (!estado || !estado.conectado || !cliente) {
    return res.status(503).json({ sucesso: false, erro: 'WhatsApp não conectado.' });
  }
  const { numeros: numerosBody, mensagem } = req.body;
  const numeros = Array.isArray(numerosBody) ? numerosBody : [];
  if (!mensagem || numeros.length === 0) {
    return res.status(400).json({ sucesso: false, erro: 'Envie "numeros" (array) e "mensagem".' });
  }
  const nums = numeros.map(n => String(n).replace(/\D/g, '')).filter(n => n.length >= 10);
  const erros = [];
  const enviados = [];
  for (const num of nums) {
    try {
      await cliente.sendMessage(num + '@c.us', mensagem);
      enviados.push(num);
    } catch (err) {
      erros.push(num + ': ' + (err && err.message ? err.message : String(err)));
    }
  }
  if (erros.length === 0) {
    historico.unshift({ data: new Date().toISOString(), numeros: enviados, mensagem: (mensagem || '').substring(0, 100), tipo: 'varios' });
    if (historico.length > LOG_MAX) historico.pop();
    return res.json({ sucesso: true, mensagem: 'Enviado para ' + enviados.length + ' número(s).' });
  }
  historico.unshift({ data: new Date().toISOString(), enviados, erros: erros.length, tipo: 'varios' });
  if (historico.length > LOG_MAX) historico.pop();
  return res.json({
    sucesso: enviados.length > 0,
    enviados,
    erros,
    mensagem: 'Enviado: ' + enviados.length + '. Falhas: ' + erros.length
  });
});

/**
 * POST /enviar-com-foto
 * Envia uma foto (e opcionalmente legenda) para um ou mais números.
 * multipart: numero, mensagem (legenda), foto (arquivo de imagem)
 */
app.post('/enviar-com-foto', upload.single('foto'), async (req, res) => {
  const cliente = getCliente(req.usuario);
  const estado = getEstadoCliente(req.usuario);
  if (!estado || !estado.conectado || !cliente) {
    return res.status(503).json({
      sucesso: false,
      erro: 'WhatsApp não está conectado. Conecte na aba Conexão.'
    });
  }

  const numero = (req.body && req.body.numero) ? req.body.numero.trim() : '';
  const mensagem = (req.body && req.body.mensagem) ? req.body.mensagem.trim() : '';
  const arquivo = req.file;

  if (!numero) {
    return res.status(400).json({
      sucesso: false,
      erro: 'Envie o campo "numero".'
    });
  }
  if (!arquivo || !arquivo.buffer) {
    return res.status(400).json({
      sucesso: false,
      erro: 'Selecione uma foto para anexar.'
    });
  }

  const mimetype = arquivo.mimetype || 'image/jpeg';
  const media = new MessageMedia(mimetype, arquivo.buffer.toString('base64'), arquivo.originalname);

  const numeros = numero.split(',').map(n => n.trim().replace(/\D/g, '')).filter(n => n.length >= 10);
  if (numeros.length === 0) {
    return res.status(400).json({
      sucesso: false,
      erro: 'Número inválido. Use formato: 558399021198'
    });
  }

  const erros = [];
  const enviados = [];

  for (const num of numeros) {
    const numeroFormatado = num + '@c.us';
    try {
      await cliente.sendMessage(numeroFormatado, media, { caption: mensagem || '' });
      enviados.push(num);
    } catch (err) {
      const msgErro = (err && err.message) ? String(err.message) : String(err);
      erros.push(num + ': ' + msgErro);
    }
  }

  if (erros.length === 0) {
    historico.unshift({ data: new Date().toISOString(), numeros: enviados, mensagem: '[Foto] ' + (mensagem || '').substring(0, 80), tipo: 'foto' });
    if (historico.length > LOG_MAX) historico.pop();
    return res.json({ sucesso: true, mensagem: 'Foto enviada para ' + enviados.length + ' número(s).' });
  }
  if (enviados.length > 0) {
    historico.unshift({ data: new Date().toISOString(), numeros: enviados, erros: erros.length, tipo: 'foto' });
    if (historico.length > LOG_MAX) historico.pop();
    return res.json({
      sucesso: false,
      enviados,
      erro: 'Enviado para alguns, falhou em outros: ' + erros.join('; ')
    });
  }
  res.status(500).json({
    sucesso: false,
    erro: 'Falha ao enviar: ' + erros.join('; ')
  });
});

/**
 * GET /api/historico
 * Histórico dos últimos envios
 */
app.get('/api/historico', (req, res) => {
  res.json({ historico });
});

/**
 * GET /api/logs
 * Logs da aplicação
 */
app.get('/api/logs', (req, res) => {
  res.json({ logs });
});

/**
 * GET /api/contatos
 * Retorna lista de contatos do WhatsApp
 */
app.get('/api/contatos', async (req, res) => {
  const cliente = getCliente(req.usuario);
  const estado = getEstadoCliente(req.usuario);
  if (!estado || !estado.conectado || !cliente) return res.status(503).json({ erro: 'WhatsApp não conectado.' });
  try {
    let contatos = [];
    if (typeof cliente.getContacts === 'function') {
      const cs = await cliente.getContacts();
      contatos = (cs || []).map(c => {
        const id = c.id && c.id._serialized ? c.id._serialized : (c.id || '');
        const numero = id ? String(id).replace('@c.us', '').replace('@s.whatsapp.net', '') : (c.number || c.phone || '');
        return { id: id, pushname: c.pushname || c.name || c.pushName || '', numero: numero, isGroup: !!c.isGroup };
      });
    } else {
      // Fallback: buscar números a partir de chats
      const chats = await cliente.getChats();
      const mapa = new Map();
      for (const chat of chats) {
        try {
          const participants = chat.isGroup ? (chat.participants || []) : [];
          if (chat.isGroup && participants.length > 0) {
            for (const p of participants) {
              const id = (p.id && p.id._serialized) ? p.id._serialized : (typeof p.id === 'string' ? p.id : '');
              const numero = id.replace('@c.us', '').replace('@s.whatsapp.net', '');
              if (numero && !mapa.has(numero)) mapa.set(numero, { numero });
            }
          } else if (!chat.isGroup) {
            const id = chat.id && chat.id._serialized ? chat.id._serialized : (chat.id || '');
            const numero = id.replace('@c.us', '').replace('@s.whatsapp.net', '');
            if (numero && !mapa.has(numero)) mapa.set(numero, { numero, nome: chat.name || '' });
          }
        } catch (_) { }
      }
      contatos = Array.from(mapa.values());
    }
    res.json({ contatos });
  } catch (e) { res.status(500).json({ erro: String(e.message || e) }); }
});

/**
 * POST /api/sincronizar-todas
 * Busca as últimas mensagens de todas as conversas (limite 50 por conversa)
 */
app.post('/api/sincronizar-todas', async (req, res) => {
  const cliente = getCliente(req.usuario);
  const estado = getEstadoCliente(req.usuario);
  if (!estado || !estado.conectado || !cliente) return res.status(503).json({ erro: 'WhatsApp não conectado.' });
  try {
    const chats = await cliente.getChats();
    const resumo = [];
    for (const chat of chats) {
      try {
        // Busca até 200 mensagens por conversa (todas disponíveis, não só 24h)
        const msgs = await chat.fetchMessages({ limit: 200 });
        resumo.push({ id: chat.id && chat.id._serialized ? chat.id._serialized : (chat.id || ''), nome: chat.name || '', mensagens: msgs.length });
      } catch (e) {
        resumo.push({ id: chat.id && chat.id._serialized ? chat.id._serialized : (chat.id || ''), nome: chat.name || '', erro: String(e.message || e) });
      }
    }
    res.json({ sucesso: true, total: resumo.length, resumo });
  } catch (e) { res.status(500).json({ erro: String(e.message || e) }); }
});

/**
 * POST /api/agendar
 * Agenda envio. Body: { "dataHora": "2025-02-14T10:00:00", "numeros": ["55..."], "mensagem": "..." }
 */
app.post('/api/agendar', (req, res) => {
  const { dataHora, numeros, mensagem } = req.body || {};
  if (!dataHora || !numeros || !Array.isArray(numeros) || numeros.length === 0 || !mensagem) {
    return res.status(400).json({ erro: 'Envie dataHora (ISO), numeros (array) e mensagem.' });
  }
  const dt = new Date(dataHora);
  if (isNaN(dt.getTime())) return res.status(400).json({ erro: 'Data/hora inválida.' });
  const nums = numeros.map(n => String(n).replace(/\D/g, '')).filter(n => n.length >= 10);
  const id = 'a' + Date.now();
  agendamentos.push({ id, dataHora: dataHora, numeros: nums, mensagem, usuario: req.usuario });
  salvarAgendamentos();
  res.json({ sucesso: true, id, mensagem: 'Agendado para ' + dt.toLocaleString('pt-BR') });
});

// Cron: verifica agendamentos a cada minuto
cron.schedule('* * * * *', async () => {
  const agora = new Date();
  const executar = agendamentos.filter(a => new Date(a.dataHora) <= agora);
  for (const a of executar) {
    const usu = a.usuario;
    if (!usu) continue;
    const cliente = getCliente(usu);
    const estado = getEstadoCliente(usu);
    if (!estado || !estado.conectado || !cliente) continue;
    try {
      for (const num of a.numeros) {
        await cliente.sendMessage(num + '@c.us', a.mensagem);
      }
      historico.unshift({ data: new Date().toISOString(), numeros: a.numeros, mensagem: '[Agendado] ' + a.mensagem.substring(0, 80), tipo: 'agendado' });
      if (historico.length > LOG_MAX) historico.pop();
      addLog('info', 'Agendamento executado: ' + a.numeros.length + ' número(s)');
    } catch (e) { addLog('erro', 'Falha agendamento: ' + e.message); }
  }
  if (executar.length > 0) {
    executar.forEach(a => {
      const i = agendamentos.indexOf(a);
      if (i >= 0) agendamentos.splice(i, 1);
    });
    salvarAgendamentos();
  }
});

/**
 * POST /enviar-csv
 * Envia mensagem para números de um arquivo CSV/TXT (um número por linha ou coluna)
 */
app.post('/enviar-csv', upload.single('arquivo'), async (req, res) => {
  const cliente = getCliente(req.usuario);
  const estado = getEstadoCliente(req.usuario);
  if (!estado || !estado.conectado || !cliente) {
    return res.status(503).json({ sucesso: false, erro: 'WhatsApp não conectado.' });
  }
  const mensagem = (req.body && req.body.mensagem) ? String(req.body.mensagem).trim() : '';
  const arquivo = req.file;
  if (!mensagem || !arquivo || !arquivo.buffer) {
    return res.status(400).json({ erro: 'Envie "mensagem" e "arquivo" (CSV ou TXT).' });
  }
  const texto = arquivo.buffer.toString('utf8');
  const linhas = texto.split(/[\r\n]+/).filter(l => l.trim());
  const numeros = new Set();
  linhas.forEach(l => {
    l.split(/[,;\t]/).forEach(c => {
      const n = c.trim().replace(/\D/g, '');
      if (n.length >= 10) numeros.add(n);
    });
  });
  const nums = Array.from(numeros);
  if (nums.length === 0) return res.status(400).json({ erro: 'Nenhum número válido no arquivo.' });
  const erros = [];
  const enviados = [];
  for (const num of nums) {
    try {
      await cliente.sendMessage(num + '@c.us', mensagem);
      enviados.push(num);
    } catch (err) {
      erros.push(num + ': ' + (err && err.message ? err.message : String(err)));
    }
  }
  historico.unshift({ data: new Date().toISOString(), numeros: enviados, mensagem: '[CSV] ' + mensagem.substring(0, 80), total: nums.length, tipo: 'csv' });
  if (historico.length > LOG_MAX) historico.pop();
  addLog('info', 'Envio CSV: ' + enviados.length + '/' + nums.length);
  res.json({ sucesso: erros.length === 0, enviados: enviados.length, erros: erros.length, total: nums.length });
});

/**
 * POST /desconectar
 * Desconecta o cliente (na próxima subida será necessário escanear o QR de novo)
 */
app.post('/desconectar', async (req, res) => {
  const usuario = req.usuario;
  const estado = getEstadoCliente(usuario);
  const cliente = estado ? estado.cliente : null;
  if (!cliente) {
    return res.json({ mensagem: 'Nenhum cliente ativo.' });
  }
  try {
    await cliente.destroy();
    // limpa timers pendentes
    try { if (estado && estado._pending && estado._pending.timer) clearTimeout(estado._pending.timer); } catch(e) {}
    delete clientesPorUsuario[usuario];
    // reinicia o cliente para gerar novo QR
    iniciarWhatsApp(usuario);
    res.json({ mensagem: 'Desconectado. Escaneie o QR Code na aba Conexão para conectar novamente.' });
  } catch (e) {
    res.status(500).json({ erro: e.message });
  }
});

// Inicia o servidor HTTP (com Socket.io)
// Tenta ligar o servidor em uma porta disponível (a partir de PORTA).
async function iniciarServidor() {
  const maxTentativas = 6; // tenta PORTA .. PORTA+5
  const base = parseInt(PORTA, 10) || 3000;
  for (let i = 0; i < maxTentativas; i++) {
    const p = base + i;
    try {
      await new Promise((resolve, reject) => {
        const onError = (err) => {
          cleanup();
          reject(err);
        };
        const onListening = () => {
          cleanup();
          resolve();
        };
        function cleanup() {
          server.removeListener('error', onError);
          server.removeListener('listening', onListening);
        }
        server.once('error', onError);
        server.once('listening', onListening);
        try { server.listen(p); } catch (e) { onError(e); }
      });
      // se chegou aqui, escutando na porta p
      console.log('\n[Brazas APIs] Servidor em http://localhost:' + p);
      console.log('[Brazas APIs] Painel: http://localhost:' + p + '/painel\n');
      return;
    } catch (err) {
      if (err && err.code === 'EADDRINUSE') {
        if (i === 0) console.warn('[Brazas APIs] Porta ' + base + ' já em uso.');
        const next = base + i + 1;
        if (i < maxTentativas - 1) console.log('[Brazas APIs] Tentando porta alternativa: ' + next);
        else {
          console.error('[Brazas APIs] Porta em uso e tentativa alternativa falhou. Saindo.');
          process.exit(1);
        }
        // continue loop para tentar próxima porta
      } else {
        console.error('[Brazas APIs] Erro ao iniciar servidor:', err && err.message ? err.message : err);
        process.exit(1);
      }
    }
  }
}

iniciarServidor();

// Graceful shutdown: destrói clientes e fecha servidor
async function fecharTudo() {
  try {
    console.log('[Brazas APIs] Encerrando, finalizando clientes...');
    for (const u of Object.keys(clientesPorUsuario)) {
      try {
        const st = clientesPorUsuario[u];
        if (st && st.cliente) {
          try { await st.cliente.destroy(); } catch (e) {}
        }
      } catch (e) {}
    }
    server.close(() => { console.log('[Brazas APIs] Servidor fechado.'); process.exit(0); });
    setTimeout(() => { console.log('[Brazas APIs] Forçando saída.'); process.exit(0); }, 5000);
  } catch (e) { console.error('Erro ao encerrar:', e); process.exit(1); }
}

process.on('SIGINT', fecharTudo);
process.on('SIGTERM', fecharTudo);
