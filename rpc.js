import { Rpc } from '@opencode/plugin/rpc';

const empty = { type: 'object', additionalProperties: false };
const view = { type: 'object', additionalProperties: true };

export const Toolkit = Rpc.define({
  id: 'ai-toolkit',
  methods: {
    list: { input: empty, output: view },
    saveProjectSelection: { input: empty, output: view },
    setDefaultAgent: {
      input: {
        type: 'object',
        properties: { id: { anyOf: [{ type: 'string', minLength: 1 }, { type: 'null' }] } },
        required: ['id'],
        additionalProperties: false,
      },
      output: view,
    },
    undoAgentDisable: {
      input: {
        type: 'object',
        properties: { token: { type: 'string', minLength: 1 } },
        required: ['token'],
        additionalProperties: false,
      },
      output: view,
    },
    toggle: {
      input: {
        type: 'object',
        properties: { kind: { enum: ['profile', 'skillset', 'skill', 'agent'] }, id: { type: 'string', minLength: 1 } },
        required: ['kind', 'id'],
        additionalProperties: false,
      },
      output: view,
    },
  },
  events: {},
});
