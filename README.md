# Forja Studio — Digital Audio Workstation (DAW)

Aplicação web de produção musical inspirada no FL Studio, com motor de áudio Web Audio API em tempo real (lookahead scheduler), sintetizadores integrados, Piano Roll, Playlist, Mixer com efeitos, exportação `.wav` offline, integração em nuvem com **Supabase** e assistência/geração musical via **Gemini API** (Lyria + composição MIDI estruturada).

## Recursos Principais

- **Motor de Áudio Web Audio API**: Agendador *lookahead* ancorado em `AudioContext.currentTime`, sem travamentos ao trocar de aba.
- **Instrumentos Sintéticos Integrados**: Kick com pitch envelope, Snare filtrado, Hi-Hat metálico, Clap 808, Baixo/Lead analógico com filtro Low-Pass e ADSR, e Pad polifônico.
- **Workspace Completo**:
  - `F5` **Playlist**: Arranjo em múltiplas tracks com blocos de Pattern e Audio Clips, zoom, corte (Slice), duplicação e Mute/Solo.
  - `F6` **Channel Rack**: Sequenciador de passos (16/32/64 steps), Swing global, múltiplos Patterns, roteamento para Mixer e controles de sintetizador.
  - `F7` **Piano Roll**: Teclado vertical clicável, quantização (`1/4` a `1/32` ou livre), Ghost Notes, seleção múltipla, painel de Velocity e gravação pelo teclado do PC (`Z–M` e `Q–P`).
  - `F9` **Mixer**: Master + 8 Inserts com VU Meters em tempo real (`AnalyserNode`), faders verticais, Pan, Mute/Solo e Rack de Efeitos (EQ 3 bandas, Filtro ressonante, Delay estéreo sincronizado ao BPM e Reverb sintético por convolução).
- **Undo / Redo**: Histórico via `zundo` (`Ctrl/Cmd+Z` e `Ctrl/Cmd+Shift+Z`) em notas, steps, clipes e mixer.
- **Exportação Offline**: Renderização em `OfflineAudioContext` para download imediato em `.wav` (16-bit PCM estéreo 44.1 kHz).
- **IA Musical (Servidor)**:
  - `POST /api/ai/compose-notes`: Gera acordes, baixos e melodias MIDI em JSON estruturado direto no Piano Roll (`gemini-helium`).
  - `POST /api/ai/generate-music`: Gera loops de 30s (`lyria-3-clip-preview`) ou faixas (`lyria-4`) em `v1beta`, salvando no Supabase Storage quando configurado.

## Estrutura do Projeto

- `server.ts` — Servidor local/Node (Express + Vite middleware em dev, `dist/` estático em produção).
- `server/apiApp.ts` — Aplicação Express compartilhada com as rotas `/api/status`, `/api/ai/*`, `/api/audio/:id` e `/api/supabase/signed-url`.
- `api/index.ts` — Função serverless da Vercel que reutiliza `server/apiApp.ts`.
- `vercel.json` — Configuração de build (`dist`), rewrites de `/api/*` e SPA fallback, timeout e headers de segurança.
- `src/audio/` — Instrumentos sintéticos, Lookahead Scheduler, Mixer FX Graph, gerador local de loops `.wav` e renderização offline.
- `src/components/daw/` — `TopBar`, `BrowserPanel`, `ChannelRack`, `PianoRoll`, `Playlist`, `Mixer`, `AiStudioDrawer`, `AuthProjectsModal`.
- `src/store/useDawStore.ts` — Estado Zustand com middleware `temporal` (Undo/Redo).
- `src/lib/supabase/client.ts` — Cliente Supabase Auth/DB/Storage com fallback local automático.
- `src/utils/music.ts` — Cálculos puros de MIDI, swing, quantização, slicing e codificação WAV (+ testes em `music.test.ts`).
- `supabase/schema.sql` — Schema Postgres completo com RLS e políticas do bucket privado `studio-audio`.

## Configuração do Supabase

1. Crie um novo projeto em [supabase.com](https://supabase.com).
2. Abra o **SQL Editor** e execute todo o conteúdo de `supabase/schema.sql`.
3. O script cria automaticamente:
   - Tabelas `profiles`, `projects` e `audio_assets`.
   - Políticas **RLS** garantindo acesso somente aos dados do próprio usuário (`auth.uid() = user_id`).
   - Bucket privado `studio-audio` com isolamento por pasta `${user_id}/...`.
4. Em **Authentication → URL Configuration**, defina:
   - **Site URL:** `https://forja-studio-omega.vercel.app/`
   - **Redirect URLs:** `https://forja-studio-omega.vercel.app/**`
5. Copie a URL do projeto, a chave pública (`publishable` / `anon`) e a chave `service_role` para as variáveis de ambiente.

## Variáveis de Ambiente

Veja `.env.example`:

```env
GEMINI_API_KEY="sua-chave-gemini"
APP_URL="https://forja-studio-omega.vercel.app"
VITE_SUPABASE_URL="https://seu-projeto.supabase.co"
VITE_SUPABASE_PUBLISHABLE_KEY="sua-chave-publica"
NEXT_PUBLIC_SUPABASE_URL="https://seu-projeto.supabase.co"
NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY="sua-chave-publica"
SUPABASE_SERVICE_ROLE_KEY="sua-service-role-key"
```

> **Nota:** Sem as variáveis do Supabase configuradas, o estúdio continua funcionando em **modo local** (salvando sessões no `localStorage`).

## Deploy na Vercel

O repositório já está configurado com `vercel.json`, `.vercelignore` e função serverless em `api/index.ts`.

1. Envie o código para um repositório no **GitHub**, **GitLab** ou **Bitbucket**.
2. Acesse [vercel.com/new](https://vercel.com/new) e importe o repositório.
3. Confirme os parâmetros detectados automaticamente pelo `vercel.json`:
   - **Framework Preset:** `Vite`
   - **Build Command:** `npm run build`
   - **Output Directory:** `dist`
4. Em **Settings → Environment Variables**, adicione as variáveis acima (`GEMINI_API_KEY` para **Compor Notas** / Lyria e, se for usar nuvem, as chaves do Supabase).
5. Clique em **Deploy**. O frontend estático sai do `dist/` e todas as rotas `/api/*` rodam via função serverless em `api/index.ts` (com `maxDuration: 60` segundos).

> **Dica:** Para geração de loops `.wav` gratuita e sem depender de API externa, o modo **Local (Gratuito)** no **IA Studio** funciona direto no navegador em qualquer deploy.

## Desenvolvimento e Testes

```bash
npm install
npx tsx --test src/utils/music.test.ts src/audio/localLoopGenerator.test.ts
npm run dev
```

Para compilar para produção:

```bash
npm run build
npm start
```

> **Geração de áudio com Lyria:** Os modelos `lyria-4` e `lyria-3-clip-preview` exigem uma chave Gemini com faturamento ativo (`Settings > Secrets` no AI Studio ou em produção).
