import { createHash } from 'node:crypto';
import { homedir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { Plugin } from '@opencode/plugin';
import { createController } from './core.mjs';
import { resolveCatalog } from './catalog-source.mjs';
import { preflightCatalog } from './preflight.mjs';
import { Toolkit } from './rpc.js';
import { enforcePlanModel } from './agent-routing.mjs';

export default Plugin.define({
  id: 'ai-toolkit',
  async setup(ctx) {
    await ctx.session.hook('experimental.model.resolve', enforcePlanModel);
    const locationHash = createHash('sha256').update(ctx.location.directory).digest('hex');
    const cacheBase = process.env.XDG_CACHE_HOME && isAbsolute(process.env.XDG_CACHE_HOME)
      ? process.env.XDG_CACHE_HOME : join(homedir(), '.cache');
    const cacheDir = join(cacheBase, 'ai-toolkit-plugin', 'locations', locationHash);
    let catalog;
    let catalogError;
    try { catalog = await resolveCatalog(ctx.options ?? {}, { cacheDir, validate: preflightCatalog }); }
    catch (error) { catalogError = `Catalog configuration failed: ${error.message}. Fix options.catalog and reload OpenCode.`; }
    const prefix = `selection/${locationHash}/`;
    const storage = {
      get: (key) => ctx.storage.get(prefix + key),
      set: (key, value) => ctx.storage.set(prefix + key, value),
    };
    const controller = createController({ repo: catalog?.root, catalogId: catalog?.id, defaultProfile: catalog?.defaultProfile, catalogWarning: catalog?.warning, catalogError, storage, skill: ctx.skill, agent: ctx.agent, directory: ctx.location.directory, registerAgents: process.env.AI_TOOLKIT_REGISTER_AGENTS === '1' });
    await controller.start();
    await ctx.rpc.register(Toolkit, {
      list: () => controller.list(),
      toggle: ({ kind, id }) => controller.toggle(kind, id),
      saveProjectSelection: () => controller.saveProjectSelection(),
    });
    const abort = new AbortController();
    void (async () => {
      try {
        for await (const event of ctx.event.subscribe({ types: ['agent.updated'], signal: abort.signal })) {
          if (event.location?.directory === ctx.location.directory) await controller.list();
        }
      } catch (error) {
        if (!abort.signal.aborted) console.error('AI Toolkit agent refresh failed:', error);
      }
    })();
    return () => abort.abort();
  },
});
