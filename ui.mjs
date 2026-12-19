export async function showToolkit(context, rpc) {
  const route = context.ui.router?.current();
  const location = (route?.type === 'session' ? context.data.session?.get(route.sessionID)?.location : undefined)
    ?? context.location ?? context.data.location.default();
  const request = { location };
  try {
    let view = await rpc.list({}, request);
    while (true) {
      const kind = await context.ui.dialog.select({
        title: `AI Toolkit — ${location.directory}`,
        options: [
          ...(view.catalogMessage ? [{ title: 'Catalog status', value: 'catalog-status', description: view.catalogMessage }] : []),
          { title: 'Profiles', value: 'profile', description: `${view.selection.profiles.length} selected` },
          { title: 'Skillsets', value: 'skillset', description: `${view.selection.skillsets.length} selected` },
          { title: 'Skills', value: 'skill', description: `${view.skills.filter((item) => item.active).length} active` },
          { title: 'Agents', value: 'agent', description: `${(view.agents ?? []).filter((item) => item.active).length} active` },
          ...(view.catalogAgents ? [{ title: 'Default agent', value: 'agent-default', description: view.defaultAgent ?? 'Use OpenCode default' }] : []),
          ...(view.agentWarning ? [{ title: 'Agent status', value: 'agent-status', description: view.agentWarning }] : []),
          ...(view.agentRegistrationDisabled ? [{ title: 'Agent registration disabled', value: 'agent-opt-in', description: 'Set AI_TOOLKIT_REGISTER_AGENTS=1 before starting the server; see README.' }] : []),
          ...(view.selectionSource === 'local' ? [{ title: 'Save selection in project', value: 'save-project', description: 'Create .opencode/ai-toolkit.json for version control' }] : []),
        ],
      });
      if (!kind) return;
      if (kind === 'catalog-status') {
        await context.ui.dialog.alert({ title: 'AI Toolkit catalog', message: view.catalogMessage });
        continue;
      }
      if (kind === 'agent-status' || kind === 'agent-opt-in') {
        await context.ui.dialog.alert({ title: 'AI Toolkit agents', message: kind === 'agent-status' ? view.agentWarning : 'Set AI_TOOLKIT_REGISTER_AGENTS=1 before starting the server. Review native disabled agents and permissions first; see the README.' });
        continue;
      }
      if (kind === 'agent-default') {
        const selected = await context.ui.dialog.select({
          title: 'AI Toolkit — Default agent',
          options: [
            { title: 'Use OpenCode default', value: '__native__' },
            ...view.agents.filter((item) => item.defaultEligible)
              .map((item) => ({ title: `${item.id === view.defaultAgent ? '[x] ' : ''}${item.id}`, value: item.id, description: item.description })),
          ],
        });
        if (!selected) continue;
        try {
          view = await rpc.setDefaultAgent({ id: selected === '__native__' ? null : selected }, request);
          await context.data.location.agent.sync(location);
        } catch (error) {
          context.ui.toast.show({ title: 'AI Toolkit', message: String(error.message ?? error), variant: 'error' });
        }
        continue;
      }
      if (kind === 'save-project') {
        try {
          view = await rpc.saveProjectSelection({}, request);
        } catch (error) {
          context.ui.toast.show({ title: 'AI Toolkit', message: String(error.message ?? error), variant: 'error' });
        }
        continue;
      }
      while (true) {
        const items = kind === 'profile' ? view.profiles : kind === 'skillset' ? view.skillsets : kind === 'agent' ? view.agents : view.skills;
        const selected = kind === 'profile' ? view.selection.profiles : view.selection.skillsets;
        const id = await context.ui.dialog.select({
          title: `AI Toolkit — ${kind} (Enter: toggle, Esc: back)`,
          options: items.map((item) => {
            const active = kind === 'agent' ? (item.selected ?? item.active) : kind === 'skill' ? item.active : selected.includes(item.id);
            return {
              title: `${active ? '[x]' : '[ ]'} ${item.id}${kind === 'agent' && item.id === view.defaultAgent ? ' (default)' : ''}`,
              value: item.id,
              description: [item.description, ...(item.warnings ?? []), item.conflict ? 'Conflicting non-Toolkit agent' : '', item.installed === false || item.available === false ? 'Not installed' : ''].filter(Boolean).join(' — '),
              disabled: kind === 'agent' && item.selected ? false : item.installed === false || item.available === false || item.conflict,
            };
          }),
          search: (query, options) => options.filter((item) =>
            `${item.title} ${item.description}`.toLowerCase().includes(query.toLowerCase())),
        });
        if (!id) break;
        try {
          let sessionSwitch;
          if (kind === 'agent' && items.find((item) => item.id === id)?.active) {
            const route = context.ui.router.current();
            const session = route?.type === 'session' ? context.data.session.get(route.sessionID) : undefined;
            if (session && (session.agent === id || (!session.agent && view.defaultAgent === id))) {
              await context.data.location.agent.sync(location);
              const alternatives = (context.data.location.agent.list(location) ?? [])
                .filter((item) => item.id !== id && !item.hidden && item.mode !== 'subagent');
              const replacement = await context.ui.dialog.select({
                title: `Switch session from ${id} before disabling it`,
                options: alternatives.map((item) => ({ title: item.name ?? item.id, value: item.id, description: item.description })),
              });
              if (!replacement) continue;
              sessionSwitch = { sessionID: session.id, agent: replacement };
            }
          }
          view = await rpc.toggle({ kind, id }, request);
          if (sessionSwitch) {
            const token = view.agentUndoToken;
            if (!token) throw new Error('Agent disable was not confirmed; session was not switched.');
            try {
              await context.client.session.switchAgent(sessionSwitch);
            } catch (switchError) {
              const details = [`Session switch failed: ${String(switchError.message ?? switchError)}`];
              try {
                view = await rpc.undoAgentDisable({ token }, request);
                details.push('Previous agent selection and Toolkit default restored.');
              } catch (error) {
                details.push(`Agent restoration failed: ${String(error.message ?? error)}`);
              } finally {
                try { view = await rpc.list({}, request); }
                catch (error) { details.push(`Toolkit view refresh failed: ${String(error.message ?? error)}`); }
                try { await context.data.location.agent.sync(location); }
                catch (error) { details.push(`Agent list refresh failed: ${String(error.message ?? error)}`); }
              }
              throw new Error(details.join(' '));
            }
          }
          if (kind === 'agent') await context.data.location.agent.sync(location);
          else await context.data.location.skill.sync(location);
        } catch (error) {
          context.ui.toast.show({ title: 'AI Toolkit', message: String(error.message ?? error), variant: 'error' });
        }
      }
    }
  } catch (error) {
    context.ui.toast.show({ title: 'AI Toolkit', message: String(error.message ?? error), variant: 'error' });
  }
}
