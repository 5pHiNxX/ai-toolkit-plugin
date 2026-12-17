import test from 'node:test';
import assert from 'node:assert/strict';
import { enforcePlanModel } from '../agent-routing.mjs';

test('plan requests use Sol high even when the session selected another OpenAI model', () => {
  const event = { agent: 'plan', kind: 'primary', model: { providerID: 'openai', id: 'gpt-6.1-terra', variant: 'low' } };
  enforcePlanModel(event);
  assert.deepEqual(event.model, { providerID: 'openai', id: 'gpt-6.2-sol', variant: 'high' });
});

test('plan refuses cross-provider requests while other agents and auxiliary requests are unchanged', () => {
  assert.throws(() => enforcePlanModel({ agent: 'plan', kind: 'primary', model: { providerID: 'other', id: 'x' } }), /openai\/gpt-6\.2-sol#high/u);
  const other = { agent: 'build', kind: 'primary', model: { providerID: 'openai', id: 'x' } };
  enforcePlanModel(other);
  assert.equal(other.model.id, 'x');
  const title = { agent: 'plan', kind: 'title', model: { providerID: 'other', id: 'x' } };
  enforcePlanModel(title);
  assert.equal(title.model.id, 'x');
});
