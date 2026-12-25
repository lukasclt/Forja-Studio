import test from 'node:test';
import assert from 'node:assert/strict';
import {
  AGENT_COOKIE_META,
  createAgentConversation,
  deriveConversationTitle,
  deserializeAgentSessionFromCookieHeader,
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

test('cookie serialization round-trips multiple conversations and Portuguese UTF-8 text', () => {
  const c1 = createAgentConversation('Sessão Trap');
  c1.messages.push(
    {
      id: 'm1',
      role: 'user',
      content: 'Ajusta o BPM para 140 e dá uma dica de mixagem no grave.',
      createdAt: '2026-12-25T12:00:00.000Z',
    },
    {
      id: 'm2',
      role: 'assistant',
      content: 'Beleza! Aplique um corte low-cut em 30Hz e sidechain suave.',
      createdAt: '2026-12-25T12:00:05.000Z',
      action: { type: 'set_bpm', bpm: 140, label: 'Ajustar BPM para 140' },
      actionApplied: true,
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
  assert.equal(restored.conversations[0].messages[0].content, c1.messages[0].content);
  assert.equal(restored.conversations[0].messages[1].action?.type, 'set_bpm');
  assert.equal(restored.conversations[0].messages[1].actionApplied, true);
  assert.equal(restored.conversations[1].title, 'Lo-Fi Café');
});

test('cookie serialization trims older content gracefully when exceeding byte budget', () => {
  const c1 = createAgentConversation('Conversa Longa');
  for (let i = 0; i < 40; i += 1) {
    c1.messages.push({
      id: `m_${i}`,
      role: i % 2 === 0 ? 'user' : 'assistant',
      content: `Mensagem número ${i} com bastante contexto de produção musical, mixagem e masterização para testar o limite do cookie.`,
      createdAt: `2026-12-25T12:${String(i).padStart(2, '0')}:00.000Z`,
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
  // Most recent message must be preserved
  const lastMsg = restored.conversations[0].messages.at(-1);
  assert.ok(lastMsg?.content.includes('Mensagem número 39'));
});

test('deserializeAgentSessionFromCookieHeader recovers safely from corrupted cookies', () => {
  assert.equal(deserializeAgentSessionFromCookieHeader(''), null);
  assert.equal(deserializeAgentSessionFromCookieHeader('forja_agent_meta=2; forja_agent_c0=abc'), null);
  assert.equal(deserializeAgentSessionFromCookieHeader('forja_agent_meta=99; forja_agent_c0=abc'), null);
  assert.equal(deserializeAgentSessionFromCookieHeader('forja_agent_meta=1; forja_agent_c0=!!!invalid!!!'), null);
});

test('validateAgentAction clamps numbers and enforces allowed instrument kinds', () => {
  const bpm = validateAgentAction({ type: 'set_bpm', bpm: 999 });
  assert.deepEqual(bpm, { type: 'set_bpm', bpm: 240, label: 'Ajustar BPM para 240' });

  const ch = validateAgentAction({ type: 'add_channel', name: 'Lead Neon', kind: 'invalid_kind' });
  assert.equal(ch?.type, 'add_channel');
  if (ch?.type === 'add_channel') {
    assert.equal(ch.kind, 'synth_lead');
  }

  assert.equal(validateAgentAction({ type: 'compose_notes', notes: [] }), undefined);
});
