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
          ...(view.selectionSource === 'local' ? [{ title: 'Save selection in project', value: 'save-project', description: 'Create .opencode/ai-toolkit.json for version control' }] : []),
        ],
      });
      if (!kind) return;
      if (kind === 'catalog-status') {
        await context.ui.dialog.alert({ title: 'AI Toolkit catalog', message: view.catalogMessage });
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
            const active = kind === 'skill' || kind === 'agent' ? item.active : selected.includes(item.id);
            return {
              title: `${active ? '[x]' : '[ ]'} ${item.id}`,
              value: item.id,
              description: [item.description, ...(item.warnings ?? []), item.conflict ? 'Conflicting non-Toolkit agent' : '', item.installed === false || item.available === false ? 'Not installed' : ''].filter(Boolean).join(' — '),
              disabled: item.installed === false || item.available === false || item.conflict,
            };
          }),
          search: (query, options) => options.filter((item) =>
            `${item.title} ${item.description}`.toLowerCase().includes(query.toLowerCase())),
        });
        if (!id) break;
        try {
          if (kind === 'agent' && items.find((item) => item.id === id)?.active) {
            const route = context.ui.router.current();
            const session = route?.type === 'session' ? context.data.session.get(route.sessionID) : undefined;
            if (session && (session.agent === id || (id === 'orchestrator' && !session.agent))) {
              await context.data.location.agent.sync(location);
              const alternatives = (context.data.location.agent.list(location) ?? [])
                .filter((item) => item.id !== id && !item.hidden && item.mode !== 'subagent');
              const replacement = await context.ui.dialog.select({
                title: `Switch session from ${id} before disabling it`,
                options: alternatives.map((item) => ({ title: item.name ?? item.id, value: item.id, description: item.description })),
              });
              if (!replacement) continue;
              await context.client.session.switchAgent({ sessionID: session.id, agent: replacement });
            }
          }
          view = await rpc.toggle({ kind, id }, request);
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
