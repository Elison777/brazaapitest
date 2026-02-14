# API de WhatsApp (sem Docker)

API em **Node.js** para enviar e gerenciar WhatsApp, **sem usar Docker**. Projeto todo em **português**.

## O que você precisa

- **Node.js** instalado (versão 18 ou superior).  
  Se não tiver: [Baixar Node.js](https://nodejs.org/) (versão LTS).

## Como rodar

### 1. Abrir a pasta do projeto

No terminal (PowerShell ou CMD), entre na pasta da API:

```bash
cd c:\Users\99218\Desktop\PROGAMAR\API - erro
```

### 2. Instalar dependências

```bash
npm install
```

### 3. Configurar (opcional)

- Se quiser mudar a porta, crie um arquivo `.env` na raiz do projeto.
- Copie o conteúdo de `.env.example` para `.env` e altere `PORTA` se precisar.

### 4. Iniciar a API

```bash
npm run iniciar
```

Ou (mais simples no Windows): dê um duplo clique em `start.cmd` na raiz do projeto.

Na primeira vez vai aparecer um **QR Code** no terminal. Escaneie com o WhatsApp do celular:

- Abra o **WhatsApp** no celular  
- **Configurações** (ou Menu) → **Dispositivos conectados** → **Conectar um dispositivo**  
- Aponte a câmera para o QR Code que apareceu no terminal  

Depois de conectado, a API fica pronta para uso.

---

## Rotas da API (endpoints)

A base da API é: `http://localhost:3000` (ou a porta que você definiu no `.env`).

| Método | Rota        | Descrição |
|--------|-------------|-----------|
| GET    | `/`         | Informações da API e lista de rotas |
| GET    | `/status`   | Ver se o WhatsApp está conectado |
| GET    | `/qr`       | Ver o QR Code no navegador (para conectar) |
| POST   | `/enviar`   | Enviar mensagem de texto |
| POST   | `/desconectar` | Desconectar e gerar novo QR depois |

### Exemplos de uso

**Ver status (conectado ou não):**

```
GET http://localhost:3000/status
```

**Enviar mensagem (POST com JSON):**

```
POST http://localhost:3000/enviar
Content-Type: application/json

{
  "numero": "5511999999999",
  "mensagem": "Olá! Mensagem enviada pela API."
}
```

- **numero**: número com DDI do país (Brasil = 55), sem `+` e sem espaços.  
- **mensagem**: texto que será enviado.

**Painel (tudo em um lugar):**

Abra no navegador: **`http://localhost:3000/painel`**

Nessa página você:
- **Vê o QR Code** para conectar o WhatsApp (se ainda não conectou).
- **Coloca o número** e a **mensagem** nos campos e clica em **Enviar mensagem**.

**Só o QR Code:** `http://localhost:3000/qr`

---

## Estrutura do projeto

```
API/
├── src/
│   └── index.js    # Servidor e lógica da API
├── .env.example    # Exemplo de configuração
├── package.json    # Dependências e scripts
└── README.md       # Este arquivo
```

A pasta `sessao-whatsapp` é criada automaticamente para guardar a sessão (assim você não precisa escanear o QR toda vez).

---

## Aviso

O uso de automação no WhatsApp pode ir contra os termos de uso do aplicativo. Use por sua conta e risco, preferencialmente para testes ou uso pessoal.

---

## Dúvidas

- **“Não tenho Node.js”** → Instale em [nodejs.org](https://nodejs.org/) (versão LTS).  
- **“QR Code não aparece”** → Espere alguns segundos e olhe de novo o terminal, ou acesse `http://localhost:3000/qr` no navegador.  
- **“Mensagem não envia”** → Confira se o número está no formato `5511999999999` (DDI + DDD + número, sem espaços).
