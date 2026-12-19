import { createHash } from 'node:crypto';
import { homedir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { Plugin } from '@opencode/plugin';
import { createController } from './core.mjs';
import { resolveCatalog } from './catalog-source.mjs';
import { preflightCatalog } from './preflight.mjs';
import { Toolkit } from './rpc.js';

export default Plugin.define({
  id: 'ai-toolkit',
  async setup(ctx) {
    const directoryHash = createHash('sha256').update(ctx.location.directory).digest('hex');
    // Keep existing directory-only agent keys for locations without a workspace.
    const agentHash = ctx.location.workspaceID === undefined ? directoryHash
      : createHash('sha256').update(JSON.stringify([ctx.location.directory, ctx.location.workspaceID])).digest('hex');
    const cacheBase = process.env.XDG_CACHE_HOME && isAbsolute(process.env.XDG_CACHE_HOME)
      ? process.env.XDG_CACHE_HOME : join(homedir(), '.cache');
    const cacheDir = join(cacheBase, 'ai-toolkit-plugin', 'locations', directoryHash);
    let catalog;
    let catalogError;
    try { catalog = await resolveCatalog(ctx.options ?? {}, { cacheDir, validate: preflightCatalog }); }
    catch (error) { catalogError = `Catalog configuration failed: ${error.message}. Fix options.catalog and reload OpenCode.`; }
    const scopedStorage = (hash) => ({
      get: (key) => ctx.storage.get(`selection/${hash}/${key}`),
      set: (key, value) => ctx.storage.set(`selection/${hash}/${key}`, value),
    });
    const storage = scopedStorage(directoryHash);
    const agentStorage = scopedStorage(agentHash);
    const controller = createController({ repo: catalog?.root, catalogId: catalog?.id, defaultProfile: catalog?.defaultProfile, catalogWarning: catalog?.warning, catalogError, storage, agentStorage, skill: ctx.skill, agent: ctx.agent, directory: ctx.location.directory, registerAgents: process.env.AI_TOOLKIT_REGISTER_AGENTS === '1' });
    await controller.start();
    await ctx.rpc.register(Toolkit, {
      list: () => controller.list(),
      toggle: ({ kind, id }) => controller.toggle(kind, id),
      saveProjectSelection: () => controller.saveProjectSelection(),
      setDefaultAgent: ({ id }) => controller.setDefaultAgent(id),
      undoAgentDisable: ({ token }) => controller.undoAgentDisable(token),
    });
    const abort = new AbortController();
    void (async () => {
      try {
        for await (const event of ctx.event.subscribe({ types: ['agent.updated'], signal: abort.signal })) {
          if (event.location?.directory === ctx.location.directory && event.location.workspaceID === ctx.location.workspaceID) await controller.list();
        }
      } catch (error) {
        if (!abort.signal.aborted) console.error('AI Toolkit agent refresh failed:', error);
      }
    })();
    return () => abort.abort();
  },
});
