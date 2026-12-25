import test from 'node:test';
import assert from 'node:assert/strict';
import {
  AGENT_COOKIE_META,
  createAgentConversation,
  deriveConversationTitle,
  deserializeAgentSessionFromCookieHeader,
  sanitizeSources,
  serializeAgentSessionToCookies,
  validateAgentAction,
  type AgentSessionData,
} from './agentCookieStore';

function buildCookieHeader(plan: ReturnType<typeof serializeAgentSessionToCookies>): string {
  const parts = [`${AGENT_COOKIE_META}=${plan.chunkCount}`];
  for (const ch of plan.chunks) {
    parts.push(`${ch.name}=${ch.value}`);
  }
  return parts.join('; ');
}

test('deriveConversationTitle truncates cleanly on word boundaries', () => {
  assert.equal(deriveConversationTitle('   '), 'Nova conversa');
  assert.equal(deriveConversationTitle('Ideia de baixo 808'), 'Ideia de baixo 808');
  const long = 'Quero uma progressão de acordes trap sombria em Ré menor';
  const title = deriveConversationTitle(long);
  assert.ok(title.endsWith('…'));
  assert.ok(title.length <= 34);
});

test('cookie serialization round-trips multiple conversations, actions[], sources, thinking, and attachment meta', () => {
  const c1 = createAgentConversation('Trap BR');
  c1.messages.push(
    {
      id: 'm1',
      role: 'user',
      content: 'Analisa este print e cria um beat de trap brasileiro.',
      createdAt: '2026-12-25T12:00:00.000Z',
      attachments: [
        { name: 'mixer.png', mimeType: 'image/png', size: 12345, kind: 'image' },
      ],
    },
    {
      id: 'm2',
      role: 'assistant',
      content: 'Pronto! Montei kick e snare pro Trap BR.',
      createdAt: '2026-12-25T12:00:05.000Z',
      thinking: 'Escolhi kick sincopado e snare nos tempos 2 e 4.',
      toolsUsed: ['set_step_pattern', 'set_bpm'],
      sources: [
        { url: 'https://example.com/trap-br', title: 'Guia Trap BR' },
      ],
      actions: [
        { type: 'set_bpm', bpm: 140, label: 'BPM 140' },
        {
          type: 'set_step_pattern',
          channelName: 'Kick Sub',
          steps: [1, 0, 0, 0, 0, 0, 0, 0.9, 0, 0, 1, 0, 0, 0, 0, 0],
          label: 'Kick Trap BR',
        },
      ],
      appliedActionIndexes: [0],
    }
  );
  const c2 = createAgentConversation('Lo-Fi Café');
  c2.messages.push({
    id: 'm3',
    role: 'user',
    content: 'Qual escala combina com acordes jazz suaves?',
    createdAt: '2026-12-25T12:05:00.000Z',
  });

  const session: AgentSessionData = {
    activeConversationId: c2.id,
    conversations: [c1, c2],
  };

  const plan = serializeAgentSessionToCookies(session);
  assert.equal(plan.trimmed, false);
  assert.ok(plan.chunkCount >= 1);

  const restored = deserializeAgentSessionFromCookieHeader(buildCookieHeader(plan));
  assert.ok(restored);
  assert.equal(restored.activeConversationId, c2.id);
  assert.equal(restored.conversations.length, 2);
  assert.equal(restored.conversations[0].messages[0].attachments?.[0].name, 'mixer.png');
  assert.equal(restored.conversations[0].messages[1].thinking?.includes('sincopado'), true);
  assert.equal(restored.conversations[0].messages[1].toolsUsed?.length, 2);
  assert.equal(restored.conversations[0].messages[1].sources?.[0].url, 'https://example.com/trap-br');
  assert.equal(restored.conversations[0].messages[1].actions?.length, 2);
  assert.deepEqual(restored.conversations[0].messages[1].appliedActionIndexes, [0]);
});

test('cookie serialization trims thinking and older messages gracefully when exceeding byte budget', () => {
  const c1 = createAgentConversation('Conversa Longa');
  for (let i = 0; i < 40; i += 1) {
    c1.messages.push({
      id: `m_${i}`,
      role: i % 2 === 0 ? 'user' : 'assistant',
      content: `Mensagem número ${i} com bastante contexto de produção musical, mixagem e masterização para testar o limite do cookie.`,
      createdAt: `2026-12-25T12:${String(i).padStart(2, '0')}:00.000Z`,
      thinking: 'Raciocínio intermediário extenso '.repeat(8),
    });
  }
  const session: AgentSessionData = {
    activeConversationId: c1.id,
    conversations: [c1],
  };

  const plan = serializeAgentSessionToCookies(session, 2, 1200);
  assert.equal(plan.trimmed, true);
  assert.ok(plan.chunkCount <= 2);
  for (const ch of plan.chunks) {
    assert.ok(ch.value.length <= 1200);
  }

  const restored = deserializeAgentSessionFromCookieHeader(buildCookieHeader(plan));
  assert.ok(restored);
  assert.ok(restored.conversations[0].messages.length >= 1);
  const lastMsg = restored.conversations[0].messages.at(-1);
  assert.ok(lastMsg?.content.includes('Mensagem número 39'));
});

test('deserializeAgentSessionFromCookieHeader recovers safely from corrupted cookies', () => {
  assert.equal(deserializeAgentSessionFromCookieHeader(''), null);
  assert.equal(deserializeAgentSessionFromCookieHeader('forja_agent_meta=2; forja_agent_c0=abc'), null);
  assert.equal(deserializeAgentSessionFromCookieHeader('forja_agent_meta=99; forja_agent_c0=abc'), null);
  assert.equal(deserializeAgentSessionFromCookieHeader('forja_agent_meta=1; forja_agent_c0=!!!invalid!!!'), null);
});

test('validateAgentAction and sanitizeSources enforce safe types, bounds, and URLs', () => {
  const bpm = validateAgentAction({ type: 'set_bpm', bpm: 999 });
  assert.deepEqual(bpm, { type: 'set_bpm', bpm: 240, label: 'Ajustar BPM para 240' });

  const ch = validateAgentAction({ type: 'add_channel', name: 'Lead Neon', kind: 'invalid_kind' });
  assert.equal(ch?.type, 'add_channel');
  if (ch?.type === 'add_channel') {
    assert.equal(ch.kind, 'synth_lead');
  }

  const pattern = validateAgentAction({
    type: 'set_step_pattern',
    channelName: 'Kick Sub',
    steps: [1.8, -0.5, 0.7],
  });
  assert.equal(pattern?.type, 'set_step_pattern');
  if (pattern?.type === 'set_step_pattern') {
    assert.deepEqual(pattern.steps, [1, 0, 0.7]);
  }

  const sources = sanitizeSources([
    { url: 'javascript:alert(1)', title: 'Bad' },
    { url: 'data:text/html,<script>', title: 'Bad2' },
    { url: 'https://forja-studio-omega.vercel.app', title: 'OK' },
  ]);
  assert.deepEqual(sources, [{ url: 'https://forja-studio-omega.vercel.app', title: 'OK' }]);
});
