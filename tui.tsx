import { Plugin } from '@opencode/plugin/tui';
import { createEffect, createSignal, onCleanup } from 'solid-js';
import { Toolkit } from './rpc.js';
import { showToolkit } from './ui.mjs';
import { createSidebarCounter } from './sidebar-state.mjs';

export default Plugin.define({
  id: 'ai-toolkit.tui',
  setup(context) {
    const rpc = context.client.rpc(Toolkit);
    context.keymap.layer(() => ({
      mode: 'global',
      commands: [{
        id: 'ai-toolkit.select',
        title: 'Manage AI Toolkit skills',
        group: 'AI Toolkit',
        palette: true,
        slash: { name: 'toolkit' },
        run: () => showToolkit(context, rpc),
      }],
    }));
    return context.ui.slot({
      append: 'sidebar.footer',
      render: (props) => {
        const [count, setCount] = createSignal<number | undefined>();
        const counter = createSidebarCounter(rpc, setCount);
        let currentLocation;
        createEffect(() => {
          currentLocation = context.data.session.get(props.sessionID)?.location ?? context.location ?? context.data.location.default();
          void counter.refresh(currentLocation);
        });
        const stop = context.data.on('skill.updated', (event) => {
          if (event.location?.directory === currentLocation?.directory) void counter.refresh(currentLocation);
        });
        onCleanup(() => { stop(); counter.dispose(); });
        return <text fg={context.theme.text.muted}>AI Toolkit · {count() ?? '…'} Skills aktiv</text>;
      },
    });
  },
});
