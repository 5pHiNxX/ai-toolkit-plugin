export function enforcePlanModel(event) {
  if (event.agent !== 'plan' || event.kind !== 'primary') return;
  if (event.model.providerID !== 'openai') {
    throw new Error('Plan requires openai/gpt-6.2-sol#high; select an OpenAI model for this session.');
  }
  event.model = { providerID: 'openai', id: 'gpt-6.2-sol', variant: 'high' };
}
